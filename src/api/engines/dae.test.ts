import {describe, expect, it} from 'vitest';
import {capabilities} from '../../../mock/fixtures';
import {daeCapabilities} from '../../../mock/fixtures/dae';
import {normalizeCapabilities} from '../capabilities';
import type {Capabilities, ConfigSource, ReportedCapabilities} from '../model';
import {engineOf, type EngineSubject} from '.';
import {daeGlobal} from './daeSettings';
import {daeListener} from './dae';
import {scanConfig} from '../../dae/text';

type Resources = Capabilities['resources'];
const patched = (patch: {[K in keyof Resources]?: Partial<Resources[K]>}): Capabilities => ({
  ...capabilities,
  resources: Object.fromEntries(
    Object.entries(capabilities.resources).map(([id, resource]) => [id, {...resource, ...patch[id as keyof Resources]}])
  ) as Resources
});
const dae = engineOf({engine: {name: 'dae', version: 'v0.9.0'}});

describe('dae', () => {
  it('is the adapter for the engine name dae reports', () => {
    expect(dae.id).toBe('dae');
    expect(dae.daeText).toBe(true);
    expect(dae.restartCommand).toBe('systemctl restart dae');
    // dae configures its API from a hidden file and applies the rest by reload; only the map's cap waits for a restart.
    expect(dae.restartOnly).toEqual(['bpf_conn_state_map_size']);
    // dae records a fixed ring of closed flows, so there is no on-demand grace period to wait out.
    expect(dae.flowDemandGraceSeconds).toBeNull();
  });

  it('addresses dae nodes and probes the way the engine does', () => {
    expect(dae.nodeModule).toBe('config.d/node.dae');
    expect(dae.warmProbes).toBe(false);
    expect(dae.groupExit).toBe(false);
  });

  it('writes a new group to the module that owns the section, else config.d/group.dae', () => {
    const source = (kind: 'main' | 'include', path: string, content: string): ConfigSource => ({
      kind,
      id: kind,
      path,
      writable: kind === 'include',
      content,
      content_sha256: '',
      bytes: content.length,
      line_count: content.split('\n').length,
      loaded_at: ''
    });
    const fallback = source('include', 'config.d/group.dae', '');
    const owner = source('include', 'config.d/main.dae', 'group {}');
    const groupSource = dae.groupSource!;
    expect(groupSource([])).toBeNull();
    expect(groupSource([fallback])).toBe(fallback);
    expect(groupSource([source('include', 'config.d/global.dae', 'global {}')])).toBeNull();
    // A demo backend may report the same path with the configuration directory prefixed.
    expect(groupSource([{...fallback, path: '/etc/dae/config.d/group.dae'}])).toMatchObject({path: '/etc/dae/config.d/group.dae'});
    expect(groupSource([fallback, owner])).toBe(owner);
    expect(groupSource([fallback, {...owner, writable: false}])).toBeNull();
    expect(groupSource([fallback, owner, owner])).toBeNull();
    // A source the page cannot reproduce is not written back.
    expect(groupSource([fallback, source('include', 'config.d/notes.dae', '/* group {} */')])).toBeNull();
  });

  it('writes the outbound mode only to the module that owns routing', () => {
    const source = (path: string, content: string): ConfigSource => ({
      kind: 'include',
      id: path,
      path,
      writable: true,
      content,
      content_sha256: '',
      bytes: content.length,
      line_count: content.split('\n').length,
      loaded_at: ''
    });
    const routing = source('config.d/routing.dae', 'routing {}');
    expect(dae.routingSource!([routing])).toBe(routing);
    expect(dae.routingSource!([source('config.d/global.dae', 'global {}')])).toBeNull();
    expect(dae.routingSource!([routing, {...routing, id: 'copy'}])).toBeNull();
    expect(dae.routingSource!([source('config.d/notes.dae', '/* routing {} */')])).toBeNull();
  });

  it('reports the bound listener from its config extension', () => {
    expect(daeListener(daeCapabilities)).toBe('0.0.0.0:9527');
    expect(daeListener(capabilities)).toBeNull();
    const without = {...capabilities, resources: {...capabilities.resources, config: {...capabilities.resources.config, 'x-dae': {}} as never}};
    expect(daeListener(without)).toBeNull();
  });

  it('accepts the share-link schemes dae parses and not honk-only ones', () => {
    // dae docs/en/configuration/api.md lists vless, vmess, trojan, ss, ssr, socks, http, hysteria2, tuic, juicity,
    // anytls and naive.
    for (const scheme of [
      'http',
      'https',
      'socks',
      'socks5',
      'ss',
      'shadowsocks',
      'ssr',
      'trojan',
      'trojan-go',
      'vmess',
      'vless',
      'hysteria2',
      'hy2',
      'tuic',
      'juicity',
      'anytls',
      'naive+https',
      'shadowtls',
      'shadow-tls',
      'simpleobfs',
      'tls',
      'utls',
      'ws',
      'wss'
    ])
      expect(dae.nodeLinkSchemes).toContain(scheme);
    expect(dae.nodeLinkSchemes).not.toContain('garbage');
    // dae comments socks4/4a out and refuses naive+quic.
    expect(dae.nodeLinkSchemes).not.toContain('socks4');
    expect(dae.nodeLinkSchemes).not.toContain('socks4a');
    expect(dae.nodeLinkSchemes).not.toContain('naive');
  });

  it('offers the global fields dae parses and leaves honk-only ones out', () => {
    expect(daeGlobal.name).toBe('global');
    const keys = daeGlobal.fields.map(field => field.key);
    for (const key of ['tproxy_port', 'so_mark_from_dae', 'disable_thp', 'auto_sniff_punt', 'udphop_interval', 'bpf_conn_state_map_size'])
      expect(keys).toContain(key);
    for (const key of [
      'data_dir',
      'store_subscribe',
      'udp_warm_node_count',
      'preconnect_node_count',
      'nfqueue_enable',
      'max_concurrent_dials',
      'log_file',
      'enable_local_tcp_fast_redirect'
    ])
      expect(keys).not.toContain(key);
    // A key the schema lists twice would write two fields.
    expect(new Set(keys).size).toBe(keys.length);
    // dae config/desc.go names error, warn, info, debug and trace; `off` is honk's.
    expect(daeGlobal.fields.find(field => field.key === 'log_level')?.choices).not.toContain('off');
    expect(dae.globalSettings).toBe(daeGlobal);
  });

  it('puts every configuration write behind api.config_write', () => {
    const readOnly = patched({config: {writable: false}});
    const writesOff = {code: 'writes-off', settings: [{key: 'api.config_write', value: 'true'}]};
    expect(dae.reason('config', readOnly)).toEqual(writesOff);
    for (const subject of ['create', 'global_settings', 'mode', 'rule_edit', 'group_edit', 'restore'] satisfies EngineSubject[])
      expect(dae.reason(subject, readOnly)).toEqual(writesOff);
    for (const subject of ['create', 'global_settings', 'mode', 'rule_edit', 'group_edit', 'restore'] satisfies EngineSubject[])
      expect(dae.reason(subject, capabilities)).toBeUndefined();
    expect(dae.reason('config', patched({config: {available: false}}))).toEqual({code: 'config-unloaded'});
    // With the layout unmanaged no setting fixes it, so the switch is not offered.
    const unmanaged = {
      ...readOnly,
      resources: {...readOnly.resources, config: {...readOnly.resources.config, 'x-dae': {layout: {kind: 'unmanaged', reason: 'layout_unmanaged'}}} as never}
    };
    expect(dae.reason('config', unmanaged)).toEqual({code: 'layout-unmanaged'});
    expect(dae.reason('global_settings', unmanaged)).toEqual({code: 'layout-unmanaged'});
  });

  it('calls an absent runtime-settings resource something dae never offers, not a missing build', () => {
    // dae omits the resource rather than reporting it off; that is still not a build gap.
    const {runtime_settings: _omitted, ...resources} = capabilities.resources;
    const without = normalizeCapabilities({...capabilities, resources} as unknown as ReportedCapabilities);
    expect(without.unreported).toContain('runtime_settings');
    expect(dae.reason('runtime_settings', without)).toEqual({code: 'build-lacks'});
  });

  it('explains node edits, services and what dae never switches on', () => {
    // dae writes inline nodes to config.d/node.dae and never to the entry file.
    expect(dae.reason('manage', capabilities)).toEqual({code: 'main-file-read-only'});
    for (const subject of ['probes', 'subscriptions'] satisfies EngineSubject[])
      expect(dae.reason(subject, capabilities)).toEqual({code: 'starting-or-stopping'});
    // Reload, suspend, resume and validation follow the running generation.
    for (const subject of ['config_validate', 'reload', 'suspend', 'resume'] satisfies EngineSubject[]) {
      expect(dae.reason(subject, capabilities)).toEqual({code: 'starting-or-stopping'});
      expect(dae.reason(subject, patched({config: {available: false}}))).toEqual({code: 'config-unloaded'});
    }
    // Geodata comes from the installation and a trace never resolves a domain live: no setting turns either on.
    expect(dae.reason('geodata_settings', capabilities)).toEqual({code: 'no-switch'});
    expect(dae.reason('trace_live', capabilities)).toEqual({code: 'no-switch'});
    // dae has no export, import or revision routes.
    for (const subject of ['export', 'import', 'revisions'] satisfies EngineSubject[]) expect(dae.reason(subject, capabilities)).toEqual({code: 'no-switch'});
    // dae always offers these.
    for (const subject of ['validate_full', 'selection', 'close', 'dns_cache_read', 'dns_cache_delete', 'dns_cache_flush'] satisfies EngineSubject[])
      expect(dae.reason(subject, capabilities)).toBeUndefined();
    expect(dae.reason('flows', capabilities)).toBeUndefined();
    expect(dae.reason('flows', patched({flows: {available: false}}))).toEqual({code: 'build-lacks'});
  });

  it('has no credentials to protect: dae hides its API source instead of redacting a returned one', () => {
    expect(dae.holdsCredentials({content: "api {\n  secret: '<redacted>'\n}"})).toBe(false);
    expect(dae.redactedSections(scanConfig("api {\n  secret: '<redacted>'\n}").blocks)).toEqual([]);
  });

  it('nests each setting in its section', () => {
    expect(dae.snippet([{key: 'api.config_write', value: 'true'}])).toBe('api {\n  config_write: true\n}');
  });
});
