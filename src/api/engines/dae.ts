import {daeGlobal, daeRestartOnly} from './daeSettings';
import {snippet} from './snippet';
import {scanConfig} from '../../dae/text';
import type {Capabilities, ConfigSource} from '../model';
import type {Engine, EngineReason, EngineSubject} from './types';

// dae reads its API settings from `api { }` at startup; a reload that changes them is rejected, and the file holding
// them is hidden from the API (cmd/config_editor.go hiddenConfigSourceName).
const api = (key: string) => `api.${key}`;
const lacks: EngineReason = {code: 'build-lacks'};
const writeSwitch = {key: api('config_write'), value: 'true'};
// dae reports its own facts inside the config resource: the layout it needs for writes, the sources it hides and the
// store it keeps them in (component/nativeapi/handlers.go).
type DaeConfig = {
  layout?: {kind?: string; reason?: string};
  hidden_sources?: string[];
  store?: {kind?: string};
  listener?: {listen?: string; anonymous_loopback?: boolean};
};
const extension = (capabilities: Capabilities): DaeConfig | undefined =>
  (capabilities.resources.config as unknown as Record<string, unknown>)['x-dae'] as DaeConfig | undefined;

// The lexer in the module's drop-in files also skips /* ... */. doona's structural scanner only skips # comments and
// treats backslashes in pairs, so a source holding either is not one the page can rewrite.
const readable = (text: string) => !text.includes('*/') && !/\\\\['"]/.test(text);

// The API reports a source's path relative to the configuration directory; a demo backend may prefix it.
const pathIs = (path: string, wanted: string) => path === wanted || path.endsWith(`/${wanted}`);

// cmd/config_layout.go:90-104 permits each section in one module, regardless of the basename.
// cmd/config_groups.go:24,103-115 uses config.d/group.dae when no module declares the group.
export function daeSectionTarget(sources: ConfigSource[], section: 'group' | 'routing'): ConfigSource | null {
  let owner: ConfigSource | null = null;
  let fallback: ConfigSource | null = null;
  for (const source of sources) {
    if (source.kind !== 'main' && source.kind !== 'include') continue;
    if (!readable(source.content)) return null;
    const writable = source.kind === 'include' && source.writable;
    if (section === 'group' && writable && pathIs(source.path, 'config.d/group.dae')) fallback = source;
    for (const block of scanConfig(source.content).blocks) {
      if (block.name !== section) continue;
      if (owner || !writable) return null;
      owner = source;
    }
  }
  return owner ?? fallback;
}

// The address the engine bound, as it reports it in its config extension. Null for an engine or build that does not
// report one. A wildcard bind (0.0.0.0) is not dialable: the page shows it next to the URL it actually uses.
export function daeListener(capabilities: Capabilities): string | null {
  const listen = extension(capabilities)?.listener?.listen;
  return typeof listen === 'string' && listen.trim() ? listen : null;
}
// dae config.rs running: the loaded sources and the engine's command channel.
const unlessRunning = (resources: Capabilities['resources']): EngineReason => ({code: resources.config.available ? 'starting-or-stopping' : 'config-unloaded'});

function reason(subject: EngineSubject, capabilities: Capabilities): EngineReason | undefined {
  const resources = capabilities.resources;
  // Builds that advertise runtime settings serve them; an older build that leaves the resource out is missing the
  // feature rather than a switch.
  if (subject === 'runtime_settings') return resources.runtime_settings.available ? undefined : lacks;
  // A resource an older build leaves out is off because that build does not have it, which is all dae can say.
  if (capabilities.unreported?.includes(subject as keyof Capabilities['resources'])) return lacks;
  switch (subject) {
    // dae cmd/config_editor.go: sources load with the running generation, and writes need api.config_write and the
    // managed layout (config.dae includes config.d/*.dae and api.dae).
    case 'config': {
      if (!resources.config.available) return {code: 'config-unloaded'};
      if (resources.config.writable !== false) return undefined;
      // The API switch takes precedence in dae's own reason: the layout is only reported when writes are on.
      return extension(capabilities)?.layout?.reason === 'layout_unmanaged' ? {code: 'layout-unmanaged'} : {code: 'writes-off', settings: [writeSwitch]};
    }
    // Creating sources, the forms, the rule and group editors and activating a revision all write the configuration
    // (config_editor.go: create is false, config_patch follows the same switch).
    case 'create':
    case 'global_settings':
    case 'mode':
    case 'rule_edit':
    case 'group_edit':
    case 'restore':
      return reason('config', capabilities);
    // dae cmd/config_nodes.go writes inline nodes to config.d/node.dae and never to the entry file, which is read-only
    // on purpose (`entry_source`); a node edit can still be refused with a name or link conflict.
    case 'manage':
      return {code: 'main-file-read-only'};
    // Probes and subscription refreshes run against the running generation.
    case 'probes':
    case 'subscriptions':
      return {code: 'starting-or-stopping'};
    // dae control: assets come from the installation and are never downloaded through the API, so there is no download
    // URL or schedule for the page to set (geodata.can_update is false).
    case 'geodata':
      return undefined;
    case 'geodata_settings':
      return {code: 'no-switch'};
    // dae implements its flows as a bounded ring that records whether or not a client reads it: there is no on-demand
    // recording to wait out, so the page shows no grace period.
    case 'flows':
      return resources.flows.available ? undefined : lacks;
    // Validation, reload, suspend and resume all follow the running generation (operations adapter).
    case 'config_validate':
    case 'reload':
    case 'suspend':
    case 'resume':
      return unlessRunning(resources);
    // dae resolves routing traces without a live DNS lookup (resolve_modes is `none` only); no setting turns the live
    // mode on.
    case 'trace_live':
      return {code: 'no-switch'};
    // dae has no create route: not a build gap, just something the engine never offers.
    // dae has no configuration extension: export, import and revisions are not routes at all.
    case 'export':
    case 'import':
    case 'revisions':
      return {code: 'no-switch'};
    // dae always offers these.
    case 'validate_full':
    case 'selection':
    case 'close':
    case 'dns_cache_read':
    case 'dns_cache_delete':
    case 'dns_cache_flush':
      return undefined;
    default:
      return lacks;
  }
}

export const dae: Engine = {
  id: 'dae',
  dialect: 'dae',
  // cmd/config_nodes.go:69-102 constructs the dialer; component/outbound/outbound.go:9-32 imports the registrations
  // from the outbound revision pinned in go.mod. socks4/4a are commented out and naive+quic refuses construction.
  nodeLinkSchemes: [
    'http',
    'https',
    'socks',
    'socks5',
    'ss',
    'shadowsocks',
    'ssr',
    'vmess',
    'vless',
    'trojan',
    'trojan-go',
    'tuic',
    'juicity',
    'hysteria2',
    'hy2',
    'anytls',
    'naive+https',
    'shadowtls',
    'shadow-tls',
    'simpleobfs',
    'tls',
    'utls',
    'ws',
    'wss'
  ],
  flowDemandGraceSeconds: null,
  globalSettings: daeGlobal,
  restartOnly: daeRestartOnly,
  // The unit the dae install guide creates (docs/en/user-guide/run-as-daemon.md).
  restartCommand: 'systemctl restart dae',
  reason,
  // dae control/datapath_snapshot.go counts TC attachments only; the cgroup, sk_lookup and dae0peer attaches are not
  // read back, so their state stays unverified.
  uncheckedHooks: ['cgroup', 'sk_lookup', 'dae0peer'],
  // dae hides `api.dae` from the API instead of redacting a returned source, so no source needs the page's care.
  holdsCredentials: () => false,
  snippet,
  redactedSections: () => [],
  daeText: true,
  // The managed layout: config.d/*.dae holds the sections and config.dae only includes them.
  sectionsInIncludes: true,
  // cmd/config_nodes.go:37: node create, update and delete all address config.d/node.dae.
  nodeModule: 'config.d/node.dae',
  // A new group goes to the module that owns the group section, or to group.dae as dae does.
  groupSource: sources => daeSectionTarget(sources, 'group'),
  // The mode marker goes to the module that owns routing; dae has no default routing module.
  routingSource: sources => daeSectionTarget(sources, 'routing'),
  // dae's group grammar has no exit field and no proxy chain section.
  groupExit: false,
  chains: false,
  // component/nativeapi/handlers_probes.go:85-88 refuses a warm probe: dae opens a fresh connection per probe.
  warmProbes: false
};
