#!/usr/bin/env node
/**
 * Hermetic mock `agentapi` CLI for E2E testing of built `dist/sidecar.mjs` + `dist/mcp-server.mjs`.
 *
 * Env vars:
 * - `ANTIGRAVITY_APP_DATA_DIR`: base dir containing `brain/<convId>/.system_generated/logs/`
 * - `PW_MOCK_STATE_DIR`: directory for `calls.jsonl`, `conversations.json`, `counter.json`
 * - `PW_MOCK_SCENARIO`: optional path to JSON file controlling responses:
 *     {
 *       "failCompact": false,
 *       "delayMs": 0,
 *       "responses": [
 *         { "content": "...", "fullContent": "...", "truncated": false, "model": "...", "thinking": "...", "delayMs": 0 }
 *       ]
 *     }
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DEFAULT_THINKING_SENTINEL = 'SECRET_THINKING_TRACE_MUST_NEVER_LEAK_9f8e7d6c';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function appendJsonl(filePath, obj) {
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(filePath, `${JSON.stringify(obj)}\n`, 'utf8');
}

function getStateDir() {
  const dir = process.env.PW_MOCK_STATE_DIR;
  if (!dir) throw new Error('Missing PW_MOCK_STATE_DIR');
  ensureDir(dir);
  return dir;
}

function getBrainDir() {
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR;
  if (!appData) throw new Error('Missing ANTIGRAVITY_APP_DATA_DIR');
  return path.join(appData, 'brain');
}

function getTranscriptPaths(convId) {
  const logsDir = path.join(getBrainDir(), convId, '.system_generated', 'logs');
  return {
    logsDir,
    transcriptPath: path.join(logsDir, 'transcript.jsonl'),
    transcriptFullPath: path.join(logsDir, 'transcript_full.jsonl'),
  };
}

function getNextStepIndex(transcriptPath) {
  try {
    const lines = fs
      .readFileSync(transcriptPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    let maxStep = -1;
    for (const line of lines) {
      const obj = JSON.parse(line);
      if (typeof obj.step_index === 'number' && obj.step_index > maxStep) {
        maxStep = obj.step_index;
      }
    }
    return maxStep + 1;
  } catch {
    return 0;
  }
}

function loadScenario() {
  const scenarioPath = process.env.PW_MOCK_SCENARIO;
  if (!scenarioPath) return {};
  return readJson(scenarioPath, {});
}

function pickScriptedResponse(stateDir, scenario, callInfo) {
  const counterPath = path.join(stateDir, 'counter.json');
  const counter = readJson(counterPath, { askIndex: 0 });
  const idx = counter.askIndex;
  counter.askIndex = idx + 1;
  writeJson(counterPath, counter);

  if (Array.isArray(scenario.responses) && scenario.responses.length > 0) {
    const entry = scenario.responses[Math.min(idx, scenario.responses.length - 1)];
    if (typeof entry === 'string') {
      return { content: entry, thinking: DEFAULT_THINKING_SENTINEL, model: callInfo.model || 'mock-model' };
    }
    return {
      content: entry.content ?? '',
      fullContent: entry.fullContent,
      truncated: Boolean(entry.truncated),
      model: entry.model ?? callInfo.model ?? 'mock-model',
      thinking: entry.thinking ?? DEFAULT_THINKING_SENTINEL,
      delayMs: entry.delayMs ?? scenario.delayMs ?? 0,
      releaseFile: entry.releaseFile,
    };
  }

  // Default smart grounded JSON response
  const prompt = callInfo.prompt || '';
  const hasEvidenceE1 = prompt.includes('[E1]');
  const defaultPayload = {
    grounded: true,
    segments: [
      {
        text: hasEvidenceE1
          ? '基于所选文献证据，数字金融发展显著缓解了企业融资约束。'
          : '经文风优化后，本文的研究论点与既有结构保持一致。',
        relation: hasEvidenceE1 ? 'paraphrase' : 'manuscript_only',
        evidenceIds: hasEvidenceE1 ? ['E1'] : [],
      },
    ],
  };

  return {
    content: `<<<PW_JSON_START>>>\n${JSON.stringify(defaultPayload)}\n<<<PW_JSON_END>>>`,
    model: callInfo.model || 'gemini-4-neon-xhigh',
    thinking: DEFAULT_THINKING_SENTINEL,
    delayMs: scenario.delayMs ?? 0,
  };
}

function emitTurnTranscriptAsync(convId, spec, userContent) {
  const { transcriptPath, transcriptFullPath } = getTranscriptPaths(convId);
  const stepUser = getNextStepIndex(transcriptPath);
  const stepTool = stepUser + 1;
  const stepFinal = stepUser + 2;
  const now = new Date().toISOString();

  appendJsonl(transcriptPath, {
    step_index: stepUser,
    source: 'USER',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: now,
    content: userContent,
  });

  // Always emit an intermediate running step so pollers see realistic progress
  appendJsonl(transcriptPath, {
    step_index: stepTool,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: now,
    model: spec.model,
    thinking: `${spec.thinking} (intermediate tool planning)`,
    tool_calls: [{ name: 'internal_noop', args: {} }],
    content: 'INTERMEDIATE_TOOL_STEP_IGNORED',
  });

  const payload = {
    transcriptPath,
    transcriptFullPath,
    stepFinal,
    spec,
    truncated: Boolean(spec.truncated && spec.fullContent),
    shortContent:
      spec.truncated && spec.fullContent
        ? `${spec.fullContent.slice(0, 40)}... [TRUNCATED]`
        : spec.content,
  };

  if (spec.releaseFile || (spec.delayMs && spec.delayMs > 0)) {
    const script = [
      "import fs from 'node:fs';",
      'const p = JSON.parse(process.argv[1]);',
      'const emit = () => {',
      "  const line = JSON.stringify({ step_index: p.stepFinal, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(), model: p.spec.model, thinking: p.spec.thinking, content: p.shortContent, ...(p.truncated ? { truncated_fields: ['content'] } : {}) }) + '\\n';",
      '  fs.appendFileSync(p.transcriptPath, line);',
      '  if (p.truncated) {',
      "    const fullLine = JSON.stringify({ step_index: p.stepFinal, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(), model: p.spec.model, thinking: p.spec.thinking, content: p.spec.fullContent }) + '\\n';",
      '    fs.appendFileSync(p.transcriptFullPath, fullLine);',
      '  }',
      '};',
      'if (p.spec.releaseFile) {',
      '  const tick = () => { if (fs.existsSync(p.spec.releaseFile)) { emit(); } else { setTimeout(tick, 40); } };',
      '  setTimeout(tick, 40);',
      '} else {',
      '  setTimeout(emit, p.spec.delayMs || 0);',
      '}',
    ].join('\n');

    const child = spawn(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(payload)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  }

  appendJsonl(transcriptPath, {
    step_index: stepFinal,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: new Date().toISOString(),
    model: spec.model,
    thinking: spec.thinking,
    content: payload.shortContent,
    ...(payload.truncated ? { truncated_fields: ['content'] } : {}),
  });

  if (payload.truncated) {
    appendJsonl(transcriptFullPath, {
      step_index: stepFinal,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: new Date().toISOString(),
      model: spec.model,
      thinking: spec.thinking,
      content: spec.fullContent,
    });
  }
  return false;
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (const arg of args) {
    if (arg === '--as-user') {
      flags.asUser = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function main() {
  const argv = process.argv.slice(2);
  const subcommand = argv[0];
  const { flags, positional } = parseFlags(argv.slice(1));
  const stateDir = getStateDir();
  const scenario = loadScenario();
  const callsPath = path.join(stateDir, 'calls.jsonl');
  const convsPath = path.join(stateDir, 'conversations.json');
  const convs = readJson(convsPath, {});

  appendJsonl(callsPath, {
    timestamp: new Date().toISOString(),
    subcommand,
    flags,
    positional,
  });

  if (subcommand === 'new-conversation') {
    const convId = crypto.randomUUID();
    const prompt = positional[0] ?? '';
    convs[convId] = {
      id: convId,
      title: flags.title ?? '',
      model: flags.model ?? '',
      createdAt: new Date().toISOString(),
      archived: false,
    };
    writeJson(convsPath, convs);

    const spec = pickScriptedResponse(stateDir, scenario, { model: flags.model, prompt });
    emitTurnTranscriptAsync(convId, spec, prompt);

    process.stdout.write(JSON.stringify({ conversationId: convId }) + '\n');
    return;
  }

  if (subcommand === 'send-message') {
    const convId = positional[0];
    const content = positional[1] ?? '';
    if (!convId) {
      process.stderr.write('Missing conversationId\n');
      process.exit(2);
    }

    if (content === '/compact') {
      if (scenario.failCompact) {
        process.stderr.write('Simulated /compact unsupported error\n');
        process.exit(1);
      }
      const { transcriptPath } = getTranscriptPaths(convId);
      const step = getNextStepIndex(transcriptPath);
      appendJsonl(transcriptPath, {
        step_index: step,
        source: 'USER',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: new Date().toISOString(),
        content: '/compact',
      });
      appendJsonl(transcriptPath, {
        step_index: step + 1,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        status: 'DONE',
        created_at: new Date().toISOString(),
        content: 'Context compacted',
      });
      process.stdout.write(JSON.stringify({ ok: true, compacted: true }) + '\n');
      return;
    }

    const spec = pickScriptedResponse(stateDir, scenario, { model: flags.model, prompt: content });
    emitTurnTranscriptAsync(convId, spec, content);
    process.stdout.write(JSON.stringify({ ok: true, conversationId: convId }) + '\n');
    return;
  }

  if (subcommand === 'get-conversation-metadata') {
    const convId = positional[0];
    const meta = convs[convId] ?? { id: convId, archived: false };
    process.stdout.write(
      JSON.stringify({
        response: {
          conversationMetadata: {
            id: convId,
            metadata: meta,
          },
        },
      }) + '\n',
    );
    return;
  }

  process.stderr.write(`Unknown mock agentapi command: ${subcommand}\n`);
  process.exit(2);
}

main();
