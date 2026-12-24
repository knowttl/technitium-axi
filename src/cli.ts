import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { commands, inventory } from './catalogue.js';
import { ToolError } from './errors.js';
import { readContracts } from './read-contracts.js';
import { writeContracts } from './write-contracts.js';

const help = {
  description: 'Manage Technitium DNS Server through one selected credential profile', commands,
  flags: ['--help', '--version', '-v', '-V', '--json', '--config', '--profile'],
  examples: ['technitium-axi status --profile <name>', 'technitium-axi schema --json', 'technitium-axi user session get'],
};

export async function main(args: string[]): Promise<void> {
  let redactor: { add: (value: string) => void; text: (value: string) => string } | undefined;
  const json = args.includes('--json');
  const print = async (value: unknown): Promise<void> => {
    const text = json ? JSON.stringify(value) : (await import('@toon-format/toon')).encode(value);
    console.log(redactor ? redactor.text(text) : text);
  };
  try {
    const options: { config?: string; profile?: string; resultFile?: string; inputFile?: string } = {};
    const readOptions: Record<string, string> = {};
    const valueFlags = new Set(['--config', '--profile', '--result-file', '--input-file', '--fields', '--max-bytes', '--max-requests', '--max-pages', '--max-elapsed-ms',
      '--confirm', '--reconcile', '--reconcile-profile',
      ...readContracts.flatMap(item => item.parameters.map(parameter => parameter.flag))]);
    const positional: string[] = [];
    const flags = new Set<string>();
    let missingValueFlag: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (!arg.startsWith('-')) { positional.push(arg); continue; }
      if (flags.has(arg)) throw new ToolError('USAGE', 'Repeated flag', 'Provide each flag once');
      flags.add(arg);
      if (valueFlags.has(arg)) {
        const value = args[i + 1];
        const hasValue = value !== undefined && !value.startsWith('-');
        if (hasValue) i++;
        if (!hasValue || (value === '' && ['--config', '--profile', '--result-file', '--input-file', '--reconcile-profile'].includes(arg))) {
          missingValueFlag ??= arg;
          continue;
        }
        if (arg === '--config') options.config = value;
        else if (arg === '--profile') options.profile = value;
        else if (arg === '--result-file') options.resultFile = value;
        else if (arg === '--input-file') options.inputFile = value;
        else readOptions[arg] = value;
      }
    }
    const requestedCommand = positional.join(' ');
    const command = requestedCommand === 'auth login' ? 'user login' : requestedCommand === 'auth logout' ? 'user logout' : requestedCommand;
    // A stray value after an unknown flag extends the positionals, so match the longest command prefix to keep the command's own flag list in the error.
    const selected = commands.filter(item => requestedCommand === item.command || requestedCommand.startsWith(`${item.command} `)).sort((a, b) => b.command.length - a.command.length)[0];
    const allowed: readonly string[] = selected ? [...selected.flags, '--version', '-v', '-V'] : help.flags;
    if ([...flags].some(flag => !allowed.includes(flag))) throw new ToolError('USAGE', 'Unknown or prohibited flag', `Valid flags: ${allowed.join(', ')}`);
    if (missingValueFlag) throw new ToolError('USAGE', 'Flag requires a value', `Use ${missingValueFlag} <value>`);
    if (command && selected?.command !== requestedCommand) throw new ToolError('USAGE', 'Unknown command or unexpected argument', 'Run technitium-axi --help');
    if (args.some(arg => ['--version', '-v', '-V'].includes(arg))) {
      console.log((JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version);
      return;
    }
    if (flags.has('--help')) {
      await print(selected ? { command: selected.command, description: selected.description, flags: selected.flags, arguments: selected.arguments,
        examples: [`technitium-axi ${selected.command}`, `technitium-axi ${selected.command} --json`] } : help);
      return;
    }
    if (command === 'schema') { await print(JSON.parse(await readFile(new URL('../axi-credential.schema.json', import.meta.url), 'utf8'))); return; }
    if (command === 'inventory') { await print(inventory); return; }
    const { acquisitionKey, configPath, loadConfig, selectProfile } = await import('./credentials.js');
    if (command === 'config path') { await print({ config: configPath(options.config) }); return; }
    if (command === 'config import') {
      if (!options.inputFile) throw new ToolError('USAGE', 'Config input is required', 'Use config import --input-file <file>');
      const { PrivateFiles } = await import('./private-file.js');
      const config = await loadConfig(resolve(options.inputFile), true);
      await new PrivateFiles().write(configPath(options.config), JSON.stringify(config));
      await print({ config: configPath(options.config), profiles: Object.keys(config.profiles).length });
      return;
    }
    if (command === 'profile list') {
      const config = await loadConfig(configPath(options.config), options.config !== undefined || process.env.TECHNITIUM_AXI_CONFIG !== undefined);
      const profiles = Object.keys(config.profiles).sort().map(name => ({ name, default: name === config.defaultProfile }));
      await print({ count: profiles.length, profiles, help: ['Run technitium-axi auth status --profile <name>'] });
      return;
    }
    if (options.resultFile && !isAbsolute(options.resultFile)) throw new ToolError('USAGE', 'Result file must be absolute', 'Use --result-file <absolute-path>');
    const readContract = readContracts.find(item => item.command === command);
    const readsModule = readContract ? await import('./reads.js') : undefined;
    if (readContract && readsModule) readsModule.readInputs(readContract, readOptions, flags.has('--full'));
    const writeContract = writeContracts.find(item => item.command === command);
    const writesModule = writeContract ? await import('./writes.js') : undefined;
    const input = writeContract && writesModule ? await writesModule.writeInput(writeContract, options.inputFile) : undefined;
    if (writeContract && ['OP-003', 'OP-004', 'OP-009', 'OP-099'].includes(writeContract.id) && flags.has('--execute') && !options.resultFile) throw new ToolError('USAGE', 'A protected result destination is required', 'Use --result-file <absolute-path>');
    if (writeContract && options.resultFile && flags.has('--execute')) {
      const { PrivateFiles } = await import('./private-file.js');
      await new PrivateFiles().destination(options.resultFile);
    }
    const { Redactor, saveResult, vendorRead } = await import('./vendor.js');
    const activeRedactor = new Redactor();
    redactor = activeRedactor;
    const credential = await selectProfile(options);
    let reconciliation;
    if (readOptions['--reconcile-profile']) {
      if (!readOptions['--reconcile'] || flags.has('--execute')) throw new ToolError('USAGE', 'A replacement profile is supported only when reconciling', 'Supply --reconcile <audit-id> and --reconcile-profile <trusted-profile>');
      const replacement = await selectProfile({ ...options, profile: readOptions['--reconcile-profile'] });
      const replacementToken = await replacement.token();
      activeRedactor.add(replacementToken);
      reconciliation = { profile: replacement.profile, token: replacementToken, name: replacement.name };
    }
    let token: string | undefined;
    const acquisition = writeContract?.id === 'OP-002' || writeContract?.id === 'OP-003' && input?.parameters.pass !== undefined;
    if (acquisition) token = await acquisitionKey();
    else if (command && command !== 'status') { token = await credential.token(); activeRedactor.add(token); }
    if (command === 'auth status') {
      await print({ profile: credential.name, source: credential.source, origin: credential.profile.origin,
        tokenKind: credential.profile.tokenKind, tokenSource: credential.tokenSource });
      return;
    }
    const result = writeContract && input && writesModule ? await writesModule.writeOperation(writeContract, input, credential.profile, credential.name, token!,
      { execute: flags.has('--execute'), ...(readOptions['--confirm'] ? { confirm: readOptions['--confirm'] } : {}),
        ...(readOptions['--reconcile'] ? { reconcile: readOptions['--reconcile'] } : {}), ...(reconciliation ? { reconciliation } : {}) }, activeRedactor)
      : readContract && readsModule && !['OP-001', 'OP-006'].includes(readContract.id)
      ? await readsModule.readOperation(credential.profile, command, token, readOptions, flags.has('--full'), activeRedactor, credential.profile.showSecrets === true)
      : await vendorRead(credential.profile, command === '' || command === 'status' ? 'status' : 'user session get', token, activeRedactor);
    if ('secret' in result && typeof result.secret === 'string') activeRedactor.add(result.secret);
    let reference;
    if (options.resultFile) {
      await saveResult(options.resultFile, result.bytes);
      reference = { path: options.resultFile, bytes: result.bytes.length, sha256: createHash('sha256').update(result.bytes).digest('hex') };
    }
    const executable = resolve(process.argv[1] ?? 'bin/technitium-axi.js');
    const home = homedir();
    await print({ ...(command === '' ? { bin: executable.startsWith(`${home}/`) ? `~${executable.slice(home.length)}` : executable, description: help.description } : {}),
      ...result.projection, ...(reference ? { result: reference } : {}) });
  } catch (error) {
    const failure = error instanceof ToolError ? error : new ToolError('CONFIG_INVALID', 'Unable to read the selected configuration or protected file', 'Check config path, SecretRef, ownership and file permissions');
    await print({ error: { code: failure.code, message: failure.message }, help: [failure.hint] });
    process.exitCode = failure.exitCode;
  }
}
