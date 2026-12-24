import { ToolError } from './errors.js';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';

type Field = { type: 'string' | 'boolean' | 'integer' | 'list' | 'ports' | 'rows'; columns?: string[]; secret?: boolean; read?: string };
const words = (text: string) => text.split(' ');
const group = (type: Field['type'], text: string): Record<string, Field> => Object.fromEntries(words(text).map(key => [key, { type }]));

// Reviewed against DNS Server 0dd592aad21eced4221a9a46204cb1a299972ca0.
export const settingsFields: Record<string, Field> = {
  ...group('string', 'dnsServerDomain defaultResponsiblePerson ipv6Mode eDnsClientSubnetIpv4Override eDnsClientSubnetIpv6Override webServiceHttpUnixSocket webServiceTlsUnixSocket webServiceTlsCertificatePath webServiceRealIpHeader webServiceCspFrameAncestorsHeader dnsOverHttpUnixSocket dnsOverHttpsUnixSocket dnsTlsCertificatePath dnsOverHttpRealIpHeader recursion blockingType proxyType proxyAddress proxyUsername forwarderProtocol loggingType logFolder'),
  ...group('boolean', 'useSoaSerialDateScheme dnsServerEnableCheckForUpdate dnsAppsEnableAutomaticUpdate enableUdpSocketPool dnssecValidation eDnsClientSubnet webServiceEnableHttpUnixSocket webServiceEnableTlsUnixSocket webServiceEnableTls webServiceEnableHttp3 webServiceHttpToTlsRedirect webServiceUseSelfSignedTlsCertificate enableEDnsClientSubnetSourceAddress enableDnsOverUdpProxy enableDnsOverTcpProxy enableDnsOverHttp enableDnsOverHttpUnixSocket enableDnsOverHttpsUnixSocket enableDnsOverTls enableDnsOverHttps enableDnsOverHttp3 enableDnsOverQuic enableDnsOverHttpHelpRedirect randomizeName qnameMinimization locallyServedDnsZones saveCache serveStale enableCachePrefetch enableBlocking allowTxtBlockingReport concurrentForwarding enableLogging ignoreResolverLogs logQueries noStackTrace useLocalTime enableInMemoryStats preferIPv6'),
  ...group('integer', 'defaultRecordTtl defaultNsRecordTtl defaultSoaRecordTtl minSoaRefresh minSoaRetry udpPayloadSize eDnsClientSubnetIPv4PrefixLength eDnsClientSubnetIPv6PrefixLength qpmLimitSampleMinutes qpmLimitUdpTruncationPercentage clientTimeout tcpSendTimeout tcpReceiveTimeout quicIdleTimeout quicMaxInboundStreams listenBacklog udpSendBufferSizeKB udpReceiveBufferSizeKB maxConcurrentResolutionsPerCore webServiceHttpPort webServiceTlsPort dnsOverUdpProxyPort dnsOverTcpProxyPort dnsOverHttpPort dnsOverTlsPort dnsOverHttpsPort dnsOverQuicPort resolverRetries resolverTimeout resolverConcurrency resolverMaxStackCount serveStaleTtl serveStaleAnswerTtl serveStaleResetTtl serveStaleMaxWaitTime cacheMaximumEntries cacheMinimumRecordTtl cacheMaximumRecordTtl cacheNegativeRecordTtl cacheFailureRecordTtl cachePrefetchEligibility cachePrefetchTrigger blockingAnswerTtl blockListUpdateIntervalHours proxyPort forwarderRetries forwarderTimeout forwarderConcurrency maxLogFileDays maxStatFileDays'),
  ...group('list', 'dnsServerLocalEndPoints dnsServerIPv4SourceAddresses dnsServerIPv6SourceAddresses zoneTransferAllowedNetworks notifyAllowedNetworks qpmLimitBypassList webServiceLocalAddresses webServiceReverseProxyAddresses dnsReverseProxyNetworkACL reverseProxyNetworkACL recursionNetworkACL blockingBypassList customBlockingAddresses blockListUrls proxyBypass forwarders'),
  socketPoolExcludedPorts: { type: 'ports' },
  qpmPrefixLimitsIPv4: { type: 'rows', columns: ['prefix', 'udpLimit', 'tcpLimit'] },
  qpmPrefixLimitsIPv6: { type: 'rows', columns: ['prefix', 'udpLimit', 'tcpLimit'] },
  tsigKeys: { type: 'rows', columns: ['keyName', 'sharedSecret', 'algorithmName'] },
  webServiceTlsCertificatePassword: { type: 'string', secret: true },
  dnsTlsCertificatePassword: { type: 'string', secret: true },
  proxyPassword: { type: 'string', secret: true },
};
for (const key of ['Type', 'Address', 'Port', 'Username', 'Password', 'Bypass']) settingsFields[`proxy${key}`]!.read = `proxy.${key === 'Bypass' ? 'bypass' : key.toLowerCase()}`;
settingsFields.reverseProxyNetworkACL!.read = 'dnsReverseProxyNetworkACL';

export const dhcpFields: Record<string, Field> = {
  ...group('string', 'name newName startingAddress endingAddress subnetMask domainName serverAddress serverHostName bootFileName routerAddress'),
  ...group('integer', 'leaseTimeDays leaseTimeHours leaseTimeMinutes offerDelayTime pingCheckTimeout pingCheckRetries dnsTtl'),
  ...group('boolean', 'pingCheckEnabled dnsUpdates dnsOverwriteForDynamicLease useThisDnsServer allowOnlyReservedLeases blockLocallyAdministeredMacAddresses ignoreClientIdentifierOption'),
  ...group('list', 'domainSearchList dnsServers winsServers ntpServers ntpServerDomainNames capwapAcIpAddresses tftpServerAddresses'),
  staticRoutes: { type: 'rows', columns: ['destination', 'subnetMask', 'router'] },
  vendorInfo: { type: 'rows', columns: ['identifier', 'information'] },
  genericOptions: { type: 'rows', columns: ['code', 'value'] },
  exclusions: { type: 'rows', columns: ['startingAddress', 'endingAddress'] },
  reservedLeases: { type: 'rows', columns: ['hostName', 'hardwareAddress', 'address', 'comments'] },
};

export const identityFields: Record<string, Field> = {
  ...group('string', 'ssoAuthority ssoClientId ssoMetadataAddress ldapServer ldapSslOption ldapBindUsername ldapSearchBase ldapUserSearchFilter ldapGroupAttribute'),
  ...group('boolean', 'ssoEnabled ssoAllowSignup ssoAllowSignupOnlyForMappedUsers ldapEnabled ldapIgnoreSslErrors ldapAllowSignup ldapAllowSignupOnlyForMappedUsers'),
  ldapPort: { type: 'integer' },
  ssoScopes: { type: 'list' },
  ssoGroupMap: { type: 'rows', columns: ['remoteGroup', 'localGroup'] },
  ldapGroupMap: { type: 'rows', columns: ['remoteGroup', 'localGroup'] },
  ssoClientSecret: { type: 'string', secret: true },
  ldapBindPassword: { type: 'string', secret: true },
};

export function validateIdentity(key: string, value: unknown, resolved = false): void {
  validateConfiguration(identityFields[key]!, value, resolved);
  if (key === 'ssoScopes' && (value as string[]).some(scope => /[|]/.test(scope))) invalid();
  if (key === 'ldapPort' && Number(value) > 65535) invalid();
  if (key === 'ldapSslOption' && !['None', 'LDAPS', 'StartTLS'].includes(String(value))) invalid();
  if (identityFields[key]!.secret && resolved && value === '************') invalid();
}

export function dhcpValue(key: string, value: unknown): unknown {
  const field = dhcpFields[key]!;
  if (value == null && ['list', 'rows'].includes(field.type)) return [];
  if (value == null && field.type === 'string') return '';
  if (['genericOptions', 'vendorInfo'].includes(key) && Array.isArray(value)) {
    const column = key === 'genericOptions' ? 'value' : 'information';
    return value.map(row => ({ ...row, [column]: typeof row?.[column] === 'string' && /^(?:[\da-fA-F]{2})+$/.test(row[column].replace(/:/g, ''))
      ? row[column].replace(/:/g, '').toUpperCase().match(/../g)!.join(':') : row?.[column] }));
  }
  if (key === 'reservedLeases' && Array.isArray(value)) return value.map(row => !object(row) ? row : ({ ...row,
    hardwareAddress: typeof row.hardwareAddress === 'string' ? row.hardwareAddress.replace(/[:-]/g, '').toUpperCase().match(/../g)?.join('-') ?? '' : row.hardwareAddress,
    hostName: row.hostName ?? '', comments: row.comments ?? '' })).sort((a, b) => String(a?.address).localeCompare(String(b?.address), 'en', { numeric: true }));
  return value;
}

export function validateDhcp(key: string, value: unknown): void {
  validateConfiguration(dhcpFields[key]!, value);
  const maximum: Record<string, number> = { leaseTimeDays: 65535, leaseTimeHours: 23, leaseTimeMinutes: 59,
    offerDelayTime: 65535, pingCheckTimeout: 65535, pingCheckRetries: 255, dnsTtl: 4294967295 };
  if (maximum[key] !== undefined && Number(value) > maximum[key]!) invalid();
  if (['name', 'newName'].includes(key) && value === '') invalid();
  if (['startingAddress', 'endingAddress', 'subnetMask', 'serverAddress', 'routerAddress'].includes(key) && value !== '' && isIP(String(value)) !== 4) invalid();
  if (['dnsServers', 'winsServers', 'ntpServers', 'capwapAcIpAddresses', 'tftpServerAddresses'].includes(key) && (value as string[]).some(address => isIP(address) !== 4)) invalid();
  if (['genericOptions', 'vendorInfo'].includes(key)) for (const row of value as Record<string, unknown>[]) {
    const hex = row[key === 'genericOptions' ? 'value' : 'information'];
    if (typeof hex !== 'string' || !/^(?:[\da-fA-F]{2})+$/.test(hex.replace(/:/g, '')) || key === 'genericOptions' && Number(row.code) > 255) invalid();
  }
}

function dhcpUsage(message: string): never {
  throw new ToolError('USAGE', message, 'Correct the DHCP scope input and preview again');
}

const dhcpNetworkFields = ['startingAddress', 'endingAddress', 'subnetMask'] as const;
const ipv4Number = (address: string) => address.split('.').reduce((number, octet) => number * 256 + Number(octet), 0);
const invalidDhcpDomain = (domain: string) => domain.length > 255 || domain !== '' && domain.split('.').some(label =>
  !label.length || label.length > 63 || label !== '*' && /[^a-zA-Z0-9_/-]/.test(label));

export function validateDhcpSetField(key: string, value: unknown): void {
  validateDhcp(key, value);
  if (key === 'leaseTimeDays' && Number(value) > 999) dhcpUsage('leaseTimeDays must be between 0 and 999');
  if (key === 'serverHostName' && String(value).length > 63) dhcpUsage('serverHostName cannot exceed 63 characters');
  if (key === 'bootFileName' && String(value).length > 127) dhcpUsage('bootFileName cannot exceed 127 characters');
  if (key === 'newName' && /[<>:"/\\|?*\x00-\x1f]/.test(String(value))) dhcpUsage('newName contains an invalid scope filename character');
  if (dhcpNetworkFields.some(field => field === key) && value === '') dhcpUsage(`${key} requires an IPv4 address`);
  if (key === 'domainName' && invalidDhcpDomain(String(value)) ||
    ['domainSearchList', 'ntpServerDomainNames'].includes(key) && (value as string[]).some(invalidDhcpDomain)) dhcpUsage(`${key} contains an invalid domain name`);
  if (key === 'staticRoutes' && (value as Record<string, string>[]).some(row =>
    [row.destination!, row.subnetMask!, row.router!].some(address => isIP(address) !== 4))) dhcpUsage('staticRoutes requires IPv4 destinations, subnet masks and routers');
  if (key === 'exclusions' && (value as Record<string, string>[]).some(({ startingAddress, endingAddress }) =>
    isIP(startingAddress!) !== 4 || isIP(endingAddress!) !== 4 ||
    ipv4Number(startingAddress!) > ipv4Number(endingAddress!))) dhcpUsage('exclusions requires ordered IPv4 address ranges');
  if (key === 'reservedLeases' && (value as Record<string, string>[]).some(({ hardwareAddress, address }) =>
    isIP(address!) !== 4 || !/^[\da-f]{2}(?:[:-][\da-f]{2})*$/i.test(hardwareAddress!))) dhcpUsage('reservedLeases requires IPv4 addresses and hexadecimal hardware octets separated by colons or hyphens');
  if (key === 'vendorInfo') {
    const identifiers = (value as Record<string, string>[]).map(row => row.identifier);
    if (new Set(identifiers).size !== identifiers.length) dhcpUsage('vendorInfo requires unique identifiers');
  }
}

export function validateDhcpNetwork(parameters: Record<string, unknown>, current?: Record<string, unknown>): void {
  const network = dhcpNetworkFields.map(field => parameters[field] ?? current?.[field]);
  if (!current && network.some(value => value === undefined)) return;
  if (network.some(value => typeof value !== 'string' || isIP(value) !== 4)) {
    throw new ToolError('UPSTREAM_INVALID', 'Scope network fields are missing or invalid', 'Read the selected scope and check the server API version', 1);
  }
  const [start, end, mask] = (network as string[]).map(ipv4Number) as [number, number, number];
  const networkAddress = (start & mask) >>> 0;
  const broadcastAddress = (networkAddress | ~mask) >>> 0;
  if (start >= end) dhcpUsage('endingAddress must be greater than startingAddress');
  if (((end & mask) >>> 0) !== networkAddress) dhcpUsage('startingAddress and endingAddress must be in the same subnet');
  if (start === networkAddress) dhcpUsage('startingAddress cannot be the network address');
  if (end === broadcastAddress) dhcpUsage('endingAddress cannot be the broadcast address');
  for (const [field, columns] of [['exclusions', ['startingAddress', 'endingAddress']], ['reservedLeases', ['address']]] as const) {
    const rows = parameters[field] as Record<string, string>[] | undefined;
    if (rows?.some(row => columns.some(column => {
      const address = ipv4Number(row[column]!);
      return address < start || address > end;
    }))) dhcpUsage(`${field} addresses must be within the resulting scope range`);
  }
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const secretColumns = new Set(['sharedSecret']);

// Every vendor secret in a settings answer, found by the field list. The server's masks are skipped.
export function settingSecrets(response: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const [key, field] of Object.entries(settingsFields)) {
    const value = settingValue(response, key);
    if (field.secret && typeof value === 'string') found.push(value);
    if (field.type === 'rows' && Array.isArray(value)) {
      for (const row of value) if (object(row)) for (const column of field.columns!) if (secretColumns.has(column) && typeof row[column] === 'string') found.push(row[column]);
    }
  }
  return found.filter(value => !/^\**$/.test(value));
}
function invalid(): never { throw new ToolError('USAGE', 'Invalid configuration field value', 'Use the configuration field types and row columns shown in inventory'); }
export function validateConfiguration(field: Field, value: unknown, resolved = false): void {
  if (field.secret && !resolved) {
    if (!object(value) || Object.keys(value).length !== 1 || !(typeof value.env === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value.env) || typeof value.file === 'string' && isAbsolute(value.file))) invalid();
    return;
  }
  if (field.type === 'boolean') { if (typeof value !== 'boolean') invalid(); }
  else if (field.type === 'integer') { if (!Number.isSafeInteger(value) || Number(value) < 0) invalid(); }
  else if (field.type === 'string') { if (typeof value !== 'string' || /[\x00\r]/.test(value) || value === '[REDACTED]') invalid(); }
  else {
    if (!Array.isArray(value)) invalid();
    for (const item of value) {
      if (field.type === 'ports') { if (!Number.isInteger(item) || item < 0 || item > 65535) invalid(); }
      else if (field.type === 'list') { if (typeof item !== 'string' || /[\x00-\x1f\x7f,]/.test(item) || item === '[REDACTED]') invalid(); }
      else {
        if (!object(item) || Object.keys(item).length !== field.columns!.length) invalid();
        for (const column of field.columns!) {
          if (secretColumns.has(column) && !resolved) { validateConfiguration({ type: 'string', secret: true }, item[column]); continue; }
          if (['prefix', 'udpLimit', 'tcpLimit', 'code'].includes(column)) {
            if (!Number.isSafeInteger(item[column]) || Number(item[column]) < 0) invalid();
          } else if (typeof item[column] !== 'string' || /[|\x00-\x1f\x7f]/.test(item[column]) || item[column] === '[REDACTED]') invalid();
        }
      }
    }
  }
}

export function configurationForm(field: Field | undefined, value: unknown): string {
  if (field?.type === 'rows') return (value as Record<string, unknown>[]).flatMap(row => field.columns!.map(column => String(row[column]))).join('|');
  return Array.isArray(value) ? value.join(',') : String(value);
}

export function settingValue(response: Record<string, unknown>, key: string): unknown {
  if (key.startsWith('proxy') && response.proxy === null) return key === 'proxyType' ? 'None' : key === 'proxyPort' ? 0 : key === 'proxyBypass' ? [] : '';
  if (key === 'enableLogging' && response.enableLogging === undefined) return response.loggingType !== 'None';
  const path = (settingsFields[key]?.read ?? key).split('.');
  let value: unknown = response;
  for (const part of path) value = object(value) ? value[part] : undefined;
  if (['proxyUsername', 'proxyPassword'].includes(key) && value == null) return '';
  if (key === 'proxyBypass' && value == null) return [];
  if (value === null && ['list', 'ports', 'rows'].includes(settingsFields[key]?.type ?? '')) return [];
  return value;
}
