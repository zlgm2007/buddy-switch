import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CodebuddyStatus {
  installed: boolean;
  version: string;
  command: string;
  authenticated: boolean;
  method: 'env' | 'credentials' | 'acp' | 'none';
  methodLabel: string;
  detail: string;
}

export interface LoginSessionView {
  id: string;
  status: 'waiting' | 'authenticated' | 'failed';
  methodId: string;
  loginUrl: string;
  error: string;
  authenticated: boolean;
}

export function getCodebuddyAuthFile(): string {
  return (
    process.env.BUDDY2_CODEBUDDY_AUTH_FILE ||
    path.join(os.homedir(), '.workbuddy', 'auth', 'workbuddy-desktop.info')
  );
}

export function readCodebuddyCredentials(authFile = getCodebuddyAuthFile()): {
  exists: boolean;
  valid: boolean;
  detail: string;
} {
  if (!fs.existsSync(authFile)) {
    return { exists: false, valid: false, detail: '未找到本机 WorkBuddy/CodeBuddy 授权凭据文件' };
  }
  try {
    const json = JSON.parse(fs.readFileSync(authFile, 'utf8')) as {
      auth?: Record<string, unknown>;
      session?: Record<string, unknown>;
      token?: Record<string, unknown>;
    };
    const auth = json.auth || json.session || json.token || null;
    const token = auth && (auth.accessToken || auth.access_token || auth.token);
    if (!token) {
      return { exists: true, valid: false, detail: '本机授权凭据缺少有效令牌' };
    }
    const norm = (v: unknown): number => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n < 1e12 ? n * 1000 : n;
    };
    const now = Date.now();
    const expiresAt = norm(auth.expiresAt ?? auth.expires_at);
    const refreshExpiresAt = norm(auth.refreshExpiresAt ?? auth.refresh_expires_at);
    const expired = Boolean(expiresAt && expiresAt < now && (!refreshExpiresAt || refreshExpiresAt < now));
    if (expired) {
      return { exists: true, valid: false, detail: '本机授权凭据已过期，请重新登录' };
    }
    return { exists: true, valid: true, detail: '本机 WorkBuddy/CodeBuddy 授权凭据有效' };
  } catch {
    return { exists: true, valid: false, detail: '本机授权凭据文件解析失败' };
  }
}

export function checkCodebuddyStatus(command = 'codebuddy'): CodebuddyStatus {
  let installed = false;
  let version = '';

  try {
    const out = execFileSync(command, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    installed = true;
    version = out.trim().split('\n')[0] || '';
  } catch {
    installed = false;
  }

  if (!installed) {
    return {
      installed: false,
      version: '',
      command,
      authenticated: false,
      method: 'none',
      methodLabel: '未安装',
      detail: '未检测到 codebuddy 命令，请先安装 @tencent-ai/codebuddy-code',
    };
  }

  if (process.env.CODEBUDDY_AUTH_TOKEN?.trim() || process.env.CODEBUDDY_API_KEY?.trim()) {
    return {
      installed: true,
      version,
      command,
      authenticated: true,
      method: 'env',
      methodLabel: '环境变量令牌',
      detail: '检测到 CODEBUDDY_AUTH_TOKEN / CODEBUDDY_API_KEY',
    };
  }

  const cred = readCodebuddyCredentials();
  if (cred.valid) {
    return {
      installed: true,
      version,
      command,
      authenticated: true,
      method: 'credentials',
      methodLabel: '本机授权凭据',
      detail: cred.detail,
    };
  }

  return {
    installed: true,
    version,
    command,
    authenticated: false,
    method: 'none',
    methodLabel: '未登录',
    detail: cred.detail,
  };
}

export function installCodebuddyCli(): Promise<{ ok: boolean; output: string; error?: string }> {
  return new Promise((resolve) => {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npmCmd, ['install', '-g', '@tencent-ai/codebuddy-code'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.on('error', (e) => resolve({ ok: false, output: out, error: e.message }));
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ ok: true, output: out.trim() });
      } else {
        resolve({ ok: false, output: out.trim(), error: err.trim() || `npm exited with code ${code}` });
      }
    });
  });
}

function extractLoginUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s"'<>]+/);
  return m ? m[0] : '';
}

interface InternalLoginSession extends LoginSessionView {
  child?: ReturnType<typeof spawn>;
  pollTimer?: ReturnType<typeof setInterval>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
}

export class CodebuddyLoginManager {
  private sessions = new Map<string, InternalLoginSession>();

  getView(sessionId: string): LoginSessionView | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return {
      id: s.id,
      status: s.status,
      methodId: s.methodId,
      loginUrl: s.loginUrl,
      error: s.error,
      authenticated: s.authenticated,
    };
  }

  private cleanup(s: InternalLoginSession): void {
    if (s.pollTimer) clearInterval(s.pollTimer);
    if (s.timeoutTimer) clearTimeout(s.timeoutTimer);
    s.pollTimer = undefined;
    s.timeoutTimer = undefined;
    if (s.child) {
      try {
        s.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      s.child = undefined;
    }
  }

  startAcpLogin(methodId = 'internal', command = 'codebuddy'): LoginSessionView {
    const status = checkCodebuddyStatus(command);
    if (!status.installed) {
      const id = crypto.randomUUID();
      const s: InternalLoginSession = {
        id,
        status: 'failed',
        methodId,
        loginUrl: '',
        error: 'CodeBuddy CLI 尚未安装，请先安装。',
        authenticated: false,
      };
      this.sessions.set(id, s);
      return this.getView(id)!;
    }

    if (status.authenticated) {
      const id = crypto.randomUUID();
      const s: InternalLoginSession = {
        id,
        status: 'authenticated',
        methodId,
        loginUrl: '',
        error: '',
        authenticated: true,
      };
      this.sessions.set(id, s);
      return this.getView(id)!;
    }

    const id = crypto.randomUUID();
    const session: InternalLoginSession = {
      id,
      status: 'waiting',
      methodId,
      loginUrl: '',
      error: '',
      authenticated: false,
    };
    this.sessions.set(id, session);

    const env = { ...process.env };
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, ['--acp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      session.status = 'failed';
      session.error = e instanceof Error ? e.message : String(e);
      return this.getView(id)!;
    }
    session.child = child;

    const sendRpc = (obj: unknown) => {
      try {
        child.stdin?.write(`${JSON.stringify(obj)}\n`);
      } catch {
        // ignore
      }
    };

    let initDone = false;
    let buf = '';
    const onText = (text: string) => {
      if (!session.loginUrl) {
        const url = extractLoginUrl(text);
        if (url) session.loginUrl = url;
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        onText(line);
        try {
          const msg = JSON.parse(line) as { id?: number; error?: { message?: string }; result?: unknown };
          if (!initDone && msg.id === 1 && (msg.result || msg.error)) {
            initDone = true;
            if (msg.error) {
              session.status = 'failed';
              session.error = msg.error.message || 'codebuddy --acp 初始化失败';
              this.cleanup(session);
              return;
            }
            sendRpc({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId } });
          } else if (initDone && msg.id === 2 && (msg.result || msg.error)) {
            if (msg.error) {
              session.status = 'failed';
              session.error = msg.error.message || 'ACP 授权失败';
              this.cleanup(session);
              return;
            }
            session.status = 'authenticated';
            session.authenticated = true;
            this.cleanup(session);
          }
        } catch {
          // non-JSON output
        }
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => onText(chunk));

    child.on('close', () => {
      if (session.status !== 'waiting') return;
      const recheck = checkCodebuddyStatus(command);
      if (recheck.authenticated) {
        session.status = 'authenticated';
        session.authenticated = true;
      } else {
        session.status = 'failed';
        session.error = session.error || '授权进程已退出，请改用终端运行 `codebuddy` 并输入 `/login`';
      }
      this.cleanup(session);
    });

    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'buddy2', version: '0.1.0' } },
    });

    session.pollTimer = setInterval(() => {
      const recheck = checkCodebuddyStatus(command);
      if (recheck.authenticated) {
        session.status = 'authenticated';
        session.authenticated = true;
        this.cleanup(session);
      }
    }, 2500);
    session.pollTimer.unref?.();

    session.timeoutTimer = setTimeout(() => {
      if (session.status === 'waiting') {
        session.status = 'failed';
        session.error = '登录超时（5 分钟），请重试';
        this.cleanup(session);
      }
    }, 5 * 60 * 1000);
    session.timeoutTimer.unref?.();

    return this.getView(id)!;
  }
}
