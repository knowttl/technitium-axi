import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ToolError } from './errors.js';

export class PrivateFiles {
  constructor(private readonly platform = process.platform) {}

  private requireFileProtection(): void {
    if (this.platform === 'win32') throw new ToolError('CONFIG_INSECURE', 'Windows file ownership and ACL verification is PENDING',
      'Use an environment-only profile with an env SecretRef and no config or result file');
  }

  private insecure(path: string): never {
    throw new ToolError('CONFIG_INSECURE', 'Unsafe file ownership, permissions or redirected path',
      `Use an owned regular file and chmod 600 ${path}`);
  }

  private insecureDirectory(path: string): never {
    throw new ToolError('CONFIG_INSECURE', 'Unsafe directory ownership, permissions or redirected path',
      `Use an owned directory and chmod 700 ${path}`);
  }

  private requireAbsolute(path: string): void {
    if (!isAbsolute(path)) throw new ToolError('CONFIG_INSECURE', `Path must be absolute: ${path}`, 'Use an absolute path');
  }

  private async direct(path: string): Promise<void> {
    this.requireAbsolute(path);
    if ((await lstat(path)).isSymbolicLink() || await realpath(path) !== resolve(path)) this.insecure(path);
  }

  async read(path: string, secret = true): Promise<string> {
    return (await this.readBytes(path, secret)).toString('utf8');
  }

  async readBytes(path: string, secret = true, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
    this.requireAbsolute(path);
    const before = await lstat(path);
    this.requireFileProtection();
    await this.direct(path);
    if (!before.isFile() || before.isSymbolicLink()) this.insecure(path);
    if (before.uid !== process.getuid?.() || (before.mode & (secret ? 0o077 : 0o022)) !== 0) this.insecure(path);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (opened.dev !== before.dev || opened.ino !== before.ino) this.insecure(path);
      if (opened.uid !== process.getuid?.() || (opened.mode & (secret ? 0o077 : 0o022)) !== 0) this.insecure(path);
      if (opened.size > maxBytes) throw new ToolError('INPUT_LIMIT', 'Protected file exceeds the input size limit', 'Use a smaller protected file');
      const bytes = await handle.readFile();
      if (bytes.length > maxBytes) throw new ToolError('INPUT_LIMIT', 'Protected file exceeds the input size limit', 'Use a smaller protected file');
      return bytes;
    } finally { await handle.close(); }
  }

  async destination(path: string): Promise<void> {
    this.requireFileProtection();
    this.requireAbsolute(path);
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.direct(directory);
    const parent = await lstat(directory);
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0) this.insecureDirectory(directory);
    try {
      await this.direct(path);
      const before = await lstat(path);
      if (!before.isFile() || before.uid !== process.getuid?.() || (before.mode & 0o077) !== 0) this.insecure(path);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) this.insecure(path);
      } finally { await handle.close(); }
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  async lock(path: string): Promise<AsyncDisposable> {
    await this.destination(path);
    const handle = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.uid !== process.getuid?.() || (opened.mode & 0o077) !== 0) this.insecure(path);
      await new Promise<void>((resolve, reject) => {
        const lockFailed = () => reject(new ToolError('CREDENTIAL_STORE_UNAVAILABLE', 'Unable to lock the credential store', 'Check the login and logout requirements in the README', 1));
        const child = spawn('flock', ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] });
        child.once('error', lockFailed);
        child.once('exit', code => code === 0 ? resolve() : lockFailed());
      });
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async write(path: string, bytes: string | Uint8Array): Promise<void> {
    await this.destination(path);
    const directory = dirname(path);
    const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      await rename(temporary, path);
      const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try { await parent.sync(); } finally { await parent.close(); }
    } finally {
      await handle.close();
      await rm(temporary, { force: true });
    }
  }

  async create(path: string, bytes: string): Promise<void> {
    this.requireFileProtection();
    this.requireAbsolute(path);
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.direct(directory);
    const parentStat = await lstat(directory);
    if (parentStat.uid !== process.getuid?.() || (parentStat.mode & 0o077) !== 0) this.insecureDirectory(directory);
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
    try { await parent.sync(); } finally { await parent.close(); }
  }
}
