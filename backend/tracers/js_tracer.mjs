#!/usr/bin/env node
/**
 * Code-D-Buggy Native Node.js (JavaScript ES6+/ESM/CJS) Execution Tracer
 * - Instant syntax validation via `node --check` before launching V8 Inspector
 * - Single clean JSON output on stdout (prevents Jackson trailing-token errors)
 */

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HARD_MAX_STEPS = 2000;
let MAX_EXEC_TIME_MS = 5000;
let MAX_HEAP_OBJECTS = 400;

class MinimalWsClient {
  constructor(wsUrl) {
    this.url = new URL(wsUrl);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.listeners = [];
    this.closeListeners = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.createConnection(
        { host: this.url.hostname, port: Number(this.url.port) },
        () => {
          const req = [
            `GET ${this.url.pathname}${this.url.search} HTTP/1.1`,
            `Host: ${this.url.host}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${key}`,
            'Sec-WebSocket-Version: 13',
            '\r\n',
          ].join('\r\n');
          socket.write(req);
        }
      );
      this.socket = socket;
      let upgraded = false;

      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!upgraded) {
          const idx = this.buffer.indexOf('\r\n\r\n');
          if (idx === -1) return;
          upgraded = true;
          this.buffer = this.buffer.subarray(idx + 4);
          resolve();
        }
        this._parseFrames();
      });

      socket.on('error', (err) => {
        if (!upgraded) reject(err);
      });
      socket.on('close', () => {
        for (const fn of this.closeListeners) fn();
      });
    });
  }

  _parseFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskBytes = masked ? 4 : 0;
      if (this.buffer.length < offset + maskBytes + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      }
      this.buffer = this.buffer.subarray(offset + maskBytes + payloadLen);

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        this._sendRaw(0x0a, payload);
        continue;
      }
      if (opcode === 0x01 || opcode === 0x00) {
        const text = payload.toString('utf8');
        for (const fn of this.listeners) fn(text);
      }
    }
  }

  _sendRaw(opcode, payloadBuf) {
    if (!this.socket || this.socket.destroyed) return;
    const len = payloadBuf.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, masked]));
  }

  send(str) {
    this._sendRaw(0x01, Buffer.from(str, 'utf8'));
  }

  onMessage(fn) {
    this.listeners.push(fn);
  }

  onClose(fn) {
    this.closeListeners.push(fn);
  }

  close() {
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || 'CDP Error'));
          else resolve(msg.result);
        } else if (msg.method) {
          const handlers = this.eventHandlers.get(msg.method) || [];
          for (const h of handlers) h(msg.params);
        }
      } catch (_) { }
    });
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(eventName, handler) {
    if (!this.eventHandlers.has(eventName)) this.eventHandlers.set(eventName, []);
    this.eventHandlers.get(eventName).push(handler);
  }
}

async function runJsTrace(code, stdinText, maxSteps) {
  const maxCap = Math.max(10, Math.min(Number(maxSteps) || HARD_MAX_STEPS, HARD_MAX_STEPS));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdb-js-'));
  const isEsm = /^\s*(import\s+|export\s+)/m.test(code);
  const fileName = isEsm ? 'user_code.mjs' : 'user_code.cjs';
  const scriptPath = path.join(tmpDir, fileName);
  fs.writeFileSync(scriptPath, code, 'utf8');

  // Instant syntax validation (<50ms) before spawning V8 Inspector
  const syntaxCheck = spawnSync(process.execPath, ['--check', scriptPath], {
    cwd: tmpDir,
    encoding: 'utf8',
    timeout: 3000,
  });
  if (syntaxCheck.status !== 0) {
    const errOut = syntaxCheck.stderr || '';
    const lineMatch = errOut.match(/user_code\.(?:cjs|mjs):(\d+)/);
    const errLine = lineMatch ? Number(lineMatch[1]) : 1;
    const msgLine =
      errOut.split('\n').find((l) => l.includes('SyntaxError:')) ||
      errOut.split('\n').filter(Boolean).slice(0, 3).join(' | ') ||
      'SyntaxError: Invalid JavaScript syntax';
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
    return {
      syntaxError: {
        message: msgLine.trim(),
        line: errLine,
        allErrors: [{ line: errLine, message: msgLine.trim() }],
      },
      totalSteps: 0,
      maxSteps: maxCap,
      truncatedAtLimit: false,
      limitErrorType: null,
      elapsedMs: 0,
      exceptionInfo: null,
      lineExecCounts: {},
      steps: [],
      runtimeInfo: {
        engine: 'Node.js V8 Inspector CDP',
        version: `Node ${process.version}`,
        mode: 'native-debugger',
      },
    };
  }

  let stdoutBuf = '';
  let stderrBuf = '';
  const steps = [];
  const lineExecCounts = {};
  let lastExecutedLine = 0;
  let truncatedAtLimit = false;
  let limitErrorType = null;
  let exceptionInfo = null;
  let syntaxError = null;
  let execStartTime = null;

  const objIdToHeapId = new Map();
  let nextHeapId = 1;
  const frameKeyToId = new Map();
  let nextFrameNum = 1;

  function getHeapId(v8ObjId) {
    if (!objIdToHeapId.has(v8ObjId)) {
      objIdToHeapId.set(v8ObjId, nextHeapId++);
    }
    return objIdToHeapId.get(v8ObjId);
  }

  let child = null;
  let ws = null;
  let hardKillTimer = null;

  try {
    child = spawn(
      process.execPath,
      ['--inspect-brk=127.0.0.1:0', scriptPath],
      {
        cwd: tmpDir,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    if (stdinText) child.stdin.write(stdinText);
    child.stdin.end();

    let wsUrl = null;
    const wsReadyPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for Node inspector')), 15000);
      child.stderr.on('data', (chunk) => {
        const s = chunk.toString('utf8');
        stderrBuf += s;
        const m = s.match(/ws:\/\/127\.0\.0\.1:\d+\/[^\s]+/);
        if (m && !wsUrl) {
          wsUrl = m[0];
          clearTimeout(timeout);
          resolve(wsUrl);
        }
      });
      child.on('exit', () => {
        clearTimeout(timeout);
        if (!wsUrl) reject(new Error(stderrBuf || 'Node exited before inspector attached'));
      });
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
    });

    await wsReadyPromise;
    ws = new MinimalWsClient(wsUrl);
    await ws.connect();
    const cdp = new CdpSession(ws);

    let userScriptId = null;
    cdp.on('Debugger.scriptParsed', (params) => {
      if (params.url && params.url.endsWith(fileName)) {
        userScriptId = params.scriptId;
      }
    });

    async function serializeRemoteObject(ro, snapHeap, heapOrder, seenHeap, depth = 0) {
      if (!ro) return { kind: 'none', val: 'undefined' };
      if (ro.type === 'undefined') return { kind: 'none', val: 'undefined' };
      if (ro.subtype === 'null') return { kind: 'none', val: 'null' };
      if (ro.type === 'boolean') return { kind: 'bool', val: ro.value ? 'true' : 'false' };
      if (ro.type === 'number') return { kind: 'num', val: String(ro.value ?? ro.unserializableValue ?? 'NaN') };
      if (ro.type === 'bigint') return { kind: 'num', val: ro.description || String(ro.unserializableValue) };
      if (ro.type === 'string') {
        const s = String(ro.value ?? '');
        return { kind: 'str', val: s.length > 300 ? s.slice(0, 300) + '…' : s };
      }
      if (ro.type === 'symbol') return { kind: 'str', val: ro.description || 'Symbol()' };
      if (ro.type === 'function') {
        if (!ro.objectId || depth > 3) {
          return { kind: 'func', val: (ro.description || 'function').split('\n')[0].slice(0, 60) };
        }
        const hid = getHeapId(ro.objectId);
        if (!seenHeap.has(hid)) {
          seenHeap.add(hid);
          heapOrder.push(hid);
          const desc = (ro.description || 'function()').split('{')[0].trim().slice(0, 60);
          snapHeap[String(hid)] = {
            id: hid,
            type: 'function',
            name: desc.replace(/^function\s*/, '').split('(')[0] || '<fn>',
            signature: desc,
            parentFrameId: null,
            defLine: 1,
          };
        }
        return { kind: 'ref', id: hid };
      }

      if (ro.type === 'object' && ro.objectId) {
        if (depth > 7 || seenHeap.size > MAX_HEAP_OBJECTS) {
          return { kind: 'str', val: ro.description || '[Object]' };
        }
        const hid = getHeapId(ro.objectId);
        if (!seenHeap.has(hid)) {
          seenHeap.add(hid);
          heapOrder.push(hid);
          let propsRes = { result: [] };
          try {
            propsRes = await cdp.call('Runtime.getProperties', {
              objectId: ro.objectId,
              ownProperties: true,
              accessorPropertiesOnly: false,
            });
          } catch (_) { }

          const ownProps = (propsRes.result || []).filter((p) => p.enumerable !== false || ro.subtype === 'array');

          if (ro.subtype === 'array') {
            const elements = [];
            for (const p of ownProps) {
              if (/^\d+$/.test(p.name) && p.value) {
                elements[Number(p.name)] = await serializeRemoteObject(p.value, snapHeap, heapOrder, seenHeap, depth + 1);
              }
            }
            snapHeap[String(hid)] = {
              id: hid,
              type: 'list',
              subType: 'Array',
              elements: elements.map((e) => e || { kind: 'none', val: 'undefined' }),
            };
          } else if (ro.subtype === 'set') {
            const elements = [];
            const entriesProp = (propsRes.internalProperties || []).find((p) => p.name === '[[Entries]]');
            if (entriesProp?.value?.objectId) {
              try {
                const eProps = await cdp.call('Runtime.getProperties', { objectId: entriesProp.value.objectId, ownProperties: true });
                for (const ep of eProps.result || []) {
                  if (/^\d+$/.test(ep.name) && ep.value?.objectId) {
                    const itemP = await cdp.call('Runtime.getProperties', { objectId: ep.value.objectId, ownProperties: true });
                    const valProp = (itemP.result || []).find((x) => x.name === 'value');
                    if (valProp?.value) {
                      elements.push(await serializeRemoteObject(valProp.value, snapHeap, heapOrder, seenHeap, depth + 1));
                    }
                  }
                }
              } catch (_) { }
            }
            snapHeap[String(hid)] = { id: hid, type: 'set', subType: 'Set', elements };
          } else if (ro.subtype === 'map') {
            const entries = [];
            const entriesProp = (propsRes.internalProperties || []).find((p) => p.name === '[[Entries]]');
            if (entriesProp?.value?.objectId) {
              try {
                const eProps = await cdp.call('Runtime.getProperties', { objectId: entriesProp.value.objectId, ownProperties: true });
                for (const ep of eProps.result || []) {
                  if (/^\d+$/.test(ep.name) && ep.value?.objectId) {
                    const itemP = await cdp.call('Runtime.getProperties', { objectId: ep.value.objectId, ownProperties: true });
                    const kP = (itemP.result || []).find((x) => x.name === 'key');
                    const vP = (itemP.result || []).find((x) => x.name === 'value');
                    if (kP?.value && vP?.value) {
                      entries.push({
                        key: await serializeRemoteObject(kP.value, snapHeap, heapOrder, seenHeap, depth + 1),
                        val: await serializeRemoteObject(vP.value, snapHeap, heapOrder, seenHeap, depth + 1),
                      });
                    }
                  }
                }
              } catch (_) { }
            }
            snapHeap[String(hid)] = { id: hid, type: 'dict', subType: 'Map', entries };
          } else if (ro.className && ro.className !== 'Object') {
            const attrs = [];
            for (const p of ownProps) {
              if (p.name === '__proto__' || !p.value) continue;
              attrs.push({
                key: p.name,
                val: await serializeRemoteObject(p.value, snapHeap, heapOrder, seenHeap, depth + 1),
              });
            }
            snapHeap[String(hid)] = { id: hid, type: 'instance', className: ro.className, attrs };
          } else {
            const entries = [];
            for (const p of ownProps.slice(0, 30)) {
              if (p.name === '__proto__' || !p.value) continue;
              entries.push({
                key: { kind: 'str', val: p.name },
                val: await serializeRemoteObject(p.value, snapHeap, heapOrder, seenHeap, depth + 1),
              });
            }
            snapHeap[String(hid)] = { id: hid, type: 'dict', subType: 'Object', entries };
          }
        }
        return { kind: 'ref', id: hid };
      }

      return { kind: 'str', val: String(ro.description || ro.value || '') };
    }

    let executionDone = false;
    let resolveDone;
    const donePromise = new Promise((r) => {
      resolveDone = r;
    });

    function finishNow() {
      if (!executionDone) {
        executionDone = true;
        if (hardKillTimer) clearTimeout(hardKillTimer);
        resolveDone();
      }
    }

    ws.onClose(finishNow);
    child.on('exit', finishNow);

    function isUserFrame(cf) {
      return (
        (userScriptId && cf.location.scriptId === userScriptId) ||
        (cf.url && cf.url.endsWith(fileName))
      );
    }

    cdp.on('Debugger.paused', async (params) => {
      try {
        if (executionDone) return;

        const topFrame = params.callFrames[0];
        const userFrames = params.callFrames.filter(isUserFrame).reverse();

        if (!topFrame || !isUserFrame(topFrame)) {
          if (userFrames.length === 0) {
            await cdp.call('Debugger.resume');
          } else {
            await cdp.call('Debugger.stepOut');
          }
          return;
        }

        if (execStartTime === null) {
          execStartTime = Date.now();
          hardKillTimer = setTimeout(() => {
            truncatedAtLimit = true;
            limitErrorType = 'TLE';
            exceptionInfo = {
              message: `TimeLimitExceeded: User code execution exceeded ${MAX_EXEC_TIME_MS}ms limit (TLE).`,
              line: lastExecutedLine || 1,
              limitType: 'TLE',
            };
            try { child.kill('SIGKILL'); } catch (_) { }
            finishNow();
          }, MAX_EXEC_TIME_MS + 400);
        }

        if (steps.length >= maxCap) {
          truncatedAtLimit = true;
          limitErrorType = 'TLE';
          exceptionInfo = {
            message: `TimeLimitExceeded: Execution exceeded ${maxCap.toLocaleString()} steps limit (TLE).`,
            line: lastExecutedLine || 1,
            limitType: 'TLE',
          };
          child.kill('SIGKILL');
          finishNow();
          return;
        }

        if (Date.now() - execStartTime > MAX_EXEC_TIME_MS) {
          truncatedAtLimit = true;
          limitErrorType = 'TLE';
          exceptionInfo = {
            message: `TimeLimitExceeded: User code execution exceeded ${MAX_EXEC_TIME_MS}ms limit (TLE).`,
            line: lastExecutedLine || 1,
            limitType: 'TLE',
          };
          child.kill('SIGKILL');
          finishNow();
          return;
        }

        const line = (topFrame.location.lineNumber || 0) + 1;
        const snapHeap = {};
        const heapOrder = [];
        const seenHeap = new Set();
        const snapFrames = [];

        for (let i = 0; i < userFrames.length; i++) {
          const cf = userFrames[i];
          const isGlobal = i === 0 && (!cf.functionName || cf.functionName === '');
          const isActive = i === userFrames.length - 1;
          const fKey = `${cf.functionName || 'global'}:${cf.location.scriptId}:${i}`;
          if (!isGlobal && !frameKeyToId.has(fKey)) frameKeyToId.set(fKey, `f${nextFrameNum++}`);

          const varsMap = new Map();
          for (const scope of cf.scopeChain || []) {
            if (scope.type === 'global') continue;
            if (!['local', 'block', 'script', 'module', 'closure'].includes(scope.type)) continue;
            if (!scope.object?.objectId) continue;
            try {
              const pRes = await cdp.call('Runtime.getProperties', {
                objectId: scope.object.objectId,
                ownProperties: true,
              });
              for (const prop of pRes.result || []) {
                if (['exports', 'require', 'module', '__filename', '__dirname', 'arguments'].includes(prop.name)) continue;
                if (!prop.value) continue;
                if (!varsMap.has(prop.name)) {
                  varsMap.set(prop.name, await serializeRemoteObject(prop.value, snapHeap, heapOrder, seenHeap, 0));
                }
              }
            } catch (_) { }
          }

          let retVal = null;
          if (isActive && !isGlobal && cf.returnValue) {
            retVal = await serializeRemoteObject(cf.returnValue, snapHeap, heapOrder, seenHeap, 0);
          }

          snapFrames.push({
            frameId: isGlobal ? 'global' : frameKeyToId.get(fKey),
            funcName: isGlobal ? 'Global frame' : cf.functionName || '<anonymous>',
            parentFrameId: null,
            isGlobal,
            isActive,
            isExitedParent: false,
            line: (cf.location.lineNumber || 0) + 1,
            vars: Array.from(varsMap.entries()).map(([name, val]) => ({ name, val })),
            returnVal: retVal,
          });
        }

        let eventName = 'step_line';
        let excMsg = null;
        if (params.reason === 'exception' || params.reason === 'promiseRejection') {
          eventName = 'exception';
          excMsg = params.data?.description || params.data?.value || 'Runtime Exception';
          exceptionInfo = { message: excMsg, line, limitType: null };
        } else if (!topFrame.functionName && topFrame.returnValue) {
          eventName = 'step_line';
        } else if (topFrame.returnValue) {
          eventName = 'return';
        }

        steps.push({
          step: steps.length,
          line,
          prevLine: lastExecutedLine,
          event: eventName,
          frames: snapFrames,
          heap: snapHeap,
          heapOrder,
          stdout: stdoutBuf,
          exception: excMsg,
        });
        lineExecCounts[line] = (lineExecCounts[line] || 0) + 1;
        lastExecutedLine = line;

        if (eventName === 'exception') {
          await cdp.call('Debugger.resume');
        } else {
          await cdp.call('Debugger.stepInto');
        }
      } catch (_) {
        try { child.kill('SIGKILL'); } catch (__) { }
        finishNow();
      }
    });

    await cdp.call('Runtime.enable');
    await cdp.call('Debugger.enable');
    await cdp.call('Debugger.setBlackboxPatterns', { patterns: ['^node:', 'internal/', 'node_modules/'] });
    await cdp.call('Debugger.setPauseOnExceptions', { state: 'uncaught' });
    await cdp.call('Runtime.runIfWaitingForDebugger');

    await donePromise;
    await new Promise((r) => setTimeout(r, 30));
    ws.close();

    if (steps.length === 0 && /SyntaxError:/m.test(stderrBuf)) {
      const lineMatch = stderrBuf.match(/user_code\.(?:cjs|mjs):(\d+)/);
      const errLine = lineMatch ? Number(lineMatch[1]) : 1;
      const msgLine = stderrBuf.split('\n').find((l) => l.includes('SyntaxError:')) || 'SyntaxError';
      syntaxError = {
        message: msgLine.trim(),
        line: errLine,
        allErrors: [{ line: errLine, message: msgLine.trim() }],
      };
    } else if (steps.length > 0 && !exceptionInfo) {
      const last = steps[steps.length - 1];
      steps.push({
        ...last,
        step: steps.length,
        prevLine: last.line,
        event: 'finished',
        stdout: stdoutBuf,
      });
    }
  } catch (err) {
    if (/SyntaxError:/m.test(stderrBuf)) {
      const lineMatch = stderrBuf.match(/user_code\.(?:cjs|mjs):(\d+)/);
      const errLine = lineMatch ? Number(lineMatch[1]) : 1;
      const msgLine = stderrBuf.split('\n').find((l) => l.includes('SyntaxError:')) || 'SyntaxError';
      syntaxError = {
        message: msgLine.trim(),
        line: errLine,
        allErrors: [{ line: errLine, message: msgLine.trim() }],
      };
    } else {
      exceptionInfo = { message: err.message || String(err), line: lastExecutedLine || 1, limitType: null };
    }
  } finally {
    if (hardKillTimer) clearTimeout(hardKillTimer);
    try { if (ws) ws.close(); } catch (_) { }
    try { if (child && !child.killed) child.kill('SIGKILL'); } catch (_) { }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
  }

  const execElapsed = execStartTime ? Date.now() - execStartTime : 0;

  return {
    syntaxError,
    totalSteps: steps.length,
    maxSteps: maxCap,
    truncatedAtLimit,
    limitErrorType,
    elapsedMs: execElapsed,
    exceptionInfo,
    lineExecCounts,
    steps,
    runtimeInfo: {
      engine: 'Node.js V8 Inspector CDP',
      version: `Node ${process.version}`,
      mode: 'native-debugger',
    },
  };
}

let rawInput = '';
let finished = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (rawInput += c));
process.stdin.on('end', async () => {
  if (finished) return;
  finished = true;
  const payload = rawInput.trim() ? JSON.parse(rawInput) : {};
  if (payload.tleExecMs) MAX_EXEC_TIME_MS = Number(payload.tleExecMs);
  if (payload.maxHeapObjects) MAX_HEAP_OBJECTS = Number(payload.maxHeapObjects);
  const result = await runJsTrace(payload.code || '', payload.stdin || '', payload.maxSteps || HARD_MAX_STEPS);
  process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
});