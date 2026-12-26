// 経路くらべ — offline route parsing and comparison. No browser APIs needed.
'use strict';
const Routes = (() => {
  const fields = {
    via: 'ネクストホップ', iface: 'インターフェース', proto: 'プロトコル',
    metric: 'AD・メトリック', state: '状態'
  };

  function address(input) {
    let s = input.toLowerCase();
    if (!s.includes(':')) {
      const parts = s.split('.');
      if (parts.length !== 4 || parts.some(n => !/^(0|[1-9]\d{0,2})$/.test(n) || +n > 255)) return null;
      return {width: 32, value: parts.reduce((n, b) => n * 256n + BigInt(b), 0n)};
    }
    if (s.includes('.')) {
      const start = s.lastIndexOf(':') + 1;
      const tail = address(s.slice(start));
      if (!tail) return null;
      s = s.slice(0, start) + (tail.value >> 16n).toString(16) + ':' + (tail.value & 65535n).toString(16);
    }
    const halves = s.split('::');
    const split = x => x ? x.split(':') : [];
    const a = split(halves[0]), b = split(halves[1]);
    const gap = 8 - a.length - b.length;
    if (halves.length > 2 || (halves.length === 2 ? gap < 1 : gap !== 0)) return null;
    if (a.concat(b).some(n => !/^[0-9a-f]{1,4}$/.test(n))) return null;
    const parts = a.concat(Array(gap).fill('0'), b);
    return {width: 128, value: parts.reduce((n, h) => n * 65536n + BigInt('0x' + h), 0n)};
  }

  function format(value, width) {
    if (width === 32) return [24n, 16n, 8n, 0n].map(k => (value >> k) & 255n).join('.');
    const groups = value.toString(16).padStart(32, '0').match(/..../g).map(h => (+('0x' + h)).toString(16));
    let best = -1, length = 1;
    for (let i = 0; i < 8; i++) {
      if (groups[i] !== '0') continue;
      let end = i + 1;
      while (groups[end] === '0') end++;
      if (end - i > length) { best = i; length = end - i; }
      i = end - 1;
    }
    return best < 0 ? groups.join(':') : groups.slice(0, best).join(':') + '::' + groups.slice(best + length).join(':');
  }

  function network(token, mask = '') {
    const [ip, bits, ...rest] = token.split('/');
    const addr = address(ip);
    if (!addr || rest.length || (mask && bits !== undefined)) return null;
    if (mask) {
      const m = address(mask);
      if (addr.width !== 32 || !m || m.width !== 32) return null;
      const binary = m.value.toString(2).padStart(32, '0');
      if (!/^1*0*$/.test(binary)) return null;
      mask = String(binary.replace(/0/g, '').length);
    }
    const n = bits ?? (mask || String(addr.width));
    if (!/^(0|[1-9]\d{0,2})$/.test(n) || +n > addr.width) return null;
    const shift = BigInt(addr.width - n);
    const value = (addr.value >> shift) << shift;
    return {cidr: format(value, addr.width) + '/' + n, width: addr.width, value, length: +n};
  }

  function gateway(s) {
    if (/^(?:on-link|リンク上|リンク上にあります|direct|connected|直結|直結経路)$/i.test(s)) return '直結';
    const ip = s.split('%')[0];
    const a = address(ip);
    return a ? format(a.value, a.width) + s.slice(ip.length) : s;
  }

  function parse(input) {
    const routes = [], warnings = [], formats = new Set();
    const text = input.replace(/^\uFEFF/, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    const lines = text.split(/\r\n?|\n/);
    let scope = '';
    function warn(line, raw, reason = '形式を判別できません') {
      warnings.push({line, raw, reason});
    }
    function add(net, data, line, raw, kind) {
      if (!net) return warn(line, raw, '宛先またはマスクが不正です');
      const route = {net, scope, via: '', iface: '', proto: '', metric: '', state: '', ...data, line, raw};
      route.via = gateway(route.via);
      if (/^[\d.]+\.[\d.]+$/.test(route.via) && !address(route.via)) {
        return warn(line, raw, 'ネクストホップが不正です');
      }
      routes.push(route);
      formats.add(kind);
    }
    if (/^\s*(?:\{|\[(?:\s*\{|\s*\]))/.test(text)) {
      parseAWS(text, add, warn);
    } else {
      let subnet, pending, current, columns, linux, win6, junosNet;
      let family = 4, table = '', inList = false, legend = false;
      const flush = () => {
        if (pending) warn(pending.line, pending.raw, '続きの経路を読み取れません');
        if (win6) warn(win6.line, win6.raw, 'ゲートウェイが見つかりません');
        pending = win6 = current = linux = null;
      };
      for (let i = 0; i < lines.length; i++) {
        const line = i + 1, raw = lines[i], s = raw.trim();
        if (!s) continue;
        if (columns) {
          parseDelimited(raw, columns, line, add, warn);
          continue;
        }
        if (win6 && /^(?:[\da-f:%]+|on-link|リンク上)$/i.test(s)) {
          add(win6.net, {...win6.data, via: s}, win6.line, win6.raw + '\n' + raw, 'Windows');
          win6 = null;
          continue;
        }
        if (linux && /^nexthop\s/.test(s)) {
          parseLinux(linux.head + ' ' + s, family, line, linux.raw + '\n' + raw, add, warn);
          continue;
        }
        if (current && /^\[\d+\/\d+\]$/.test(s)) {
          current.metric = s.slice(1,-1);
          pending = {...current, raw: current.raw + '\n' + raw};
          continue;
        }
        if (current && /^(?:\[\d+\/\d+\]\s*)?(?:via\b|is (?:directly|a summary))/i.test(s)) {
          parsePath(current, s, line, pending || current, raw, add, warn);
          pending = null;
          continue;
        }
        flush();
        if (/^(?:[-=]{3,}|[\w@./():\\-]*\s*[>#$])$/.test(s)) continue;
        const cmd = s.match(/^(?:\S*(?:\s+\(\S+\))?\s*[#>$]\s*)?(?:show (?:ip |ipv6 )?route\b|get router info6? routing-table\b|route(?:\.exe)? (?:print|-n)\b|ip (?:-6 |-4 )?(?:route|r)\b(?!\s+table for VRF))/i);
        if (cmd) {
          family = /(?:-6|ipv6)/i.test(s) ? 6 : 4;
          scope = s.match(/\bvrf\s+(\S+)/i)?.[1] || '';
          subnet = null;
          inList = false;
          table = '';
          continue;
        }
        const vrf = s.match(/^(?:Routing Table:\s*|Routing table for VRF\s*=?\s*|(?:IP|IPv6) Route Table for VRF\s+)["']?([^"'\s]+)/i);
        if (vrf) { scope = vrf[1]; subnet = null; continue; }
        if (/^'.+' .*denotes\s/.test(s) || /^\+ = Active Route\b/.test(s)) continue;
        const nx = s.match(/^(\S+),\s*ubest\/mbest:\s*\d+\/\d+/i);
        if (nx) {
          const net = network(nx[1]);
          let hops = 0;
          while (/^\s*\*{0,2}via\s/i.test(lines[i+1] || '')) {
            const hop = lines[++i];
            const parts = hop.trim().split(/,\s*/);
            const metric = parts.findIndex(p => /^\[\d+\/\d+\]$/.test(p));
            const match = parts[0].match(/^(\*{0,2})via\s+(\S+)$/i);
            if (!match || metric < 1 || !parts[metric+2]) {
              warn(i+1, hop, 'NX-OS の経路の書式を確認してください');
              continue;
            }
            const state = [match[1], ...parts.slice(metric + 3)].filter(Boolean).join(' ');
            add(net, {via: match[2], iface: parts.slice(1, metric).join(', '),
              metric: parts[metric].slice(1,-1), proto: parts[metric+2], state},
              line, raw + '\n' + hop, 'NX-OS');
            hops++;
          }
          if (!hops) warn(line, raw, 'NX-OS の経路の続きがありません');
          continue;
        }
        const junosTable = s.match(/^(\S+):\s+\d+\s+destinations?,\s+\d+\s+routes?\b/i);
        if (junosTable) { scope = junosTable[1]; junosNet = null; continue; }
        const junos = s.match(/^(?:(\S+\/\d+)\s+)?([*+-]?)\s*\[([A-Za-z][\w-]*)\/(\d+)\]\s*(.*)$/);
        if (junos) {
          if (junos[1]) junosNet = network(junos[1]);
          const cost = junos[5].match(/\bmetric\s+(\d+)/i)?.[1];
          const metric = [junos[4],cost].filter(Boolean).join('/');
          const meta = [junos[2], ...junos[5].split(/,\s*/).slice(1).filter(p => !/^metric \d+$/i.test(p))];
          const source = [raw];
          let hops = 0;
          while (i + 1 < lines.length) {
            const path = lines[i+1].trim();
            if (/^(?:AS path|Validation State):/i.test(path)) {
              meta.push(path);
              source.push(lines[++i]);
              continue;
            }
            const hop = path.match(/^(>)?\s*(?:(?:to\s+(\S+)\s+|Local\s+)?via\s+([^,\s]+)|((?:Reject|Discard|Receive|Local)\b))(.*)$/i);
            if (!hop) break;
            const state = [...meta, hop[1], hop[5].trim()].filter(Boolean).join(' ');
            add(junosNet, {via: hop[2] || hop[4] || '直結', iface: hop[3] || '', proto: junos[3], metric, state},
              line, source.concat(lines[++i]).join('\n'), 'Junos');
            hops++;
          }
          if (!hops) warn(line, raw, 'Junos の経路の続きがありません');
          continue;
        }
        junosNet = null;
        const heading = s.match(/^([\d.]+)\/(\d+) is (variably )?subnetted\b/i);
        if (heading) {
          subnet = heading[3] ? null : {base: heading[1], bits: heading[2]};
          continue;
        }
        if (/^(?:Interface List|インターフェイス一覧|インターフェイス リスト|インターフェース一覧)/i.test(s)) { inList = true; continue; }
        if (/^IPv[46]\s*(?:Route Table|ルート テーブル|ルートテーブル)/i.test(s)) {
          inList = false; family = +s[3]; scope = ''; table = ''; continue;
        }
        if (inList && /^\d+\s*\.{2}/.test(s)) continue;
        if (/^(?:Persistent Routes|固定ルート|永続ルート|永久ルート)/i.test(s)) { table = '固定'; continue; }
        if (/^(?:Active Routes|アクティブ ルート|アクティブなルート)/i.test(s)) { table = ''; continue; }
        if (/^Codes?:/i.test(s)) { legend = true; continue; }
        if (legend && /^(?:\S+(?: \S+)?\s+-\s+|override |replicated |next hop )/i.test(s)) continue;
        legend = false;
        if (/^(?:Gateway of last resort|Default gateway is|IPv6 Routing Table|IPv6 Routing Protocol|Route Source|None$|なし$|ネットワーク\s*(?:宛先|アドレス)|Network (?:Destination|Address)\s+Netmask|If\s+(?:Metric|メトリック)|Kernel IP routing table|Destination\s+Gateway\s+Genmask|#\s)/i.test(s)) continue;
        const header = delimitedHeader(s);
        if (header) { columns = header; continue; }
        const t = s.split(/\s+/);
        if (/^\d+\.\d+\.\d+\.\d+$/.test(t[0]) && /^[\d.]+$/.test(t[1] || '') && t[1].includes('.')) {
          if (t.length === 8 && /^[A-Z!]+$/i.test(t[3])) {
            add(network(t[0], t[2]), {via: t[1] === '0.0.0.0' ? '直結' : t[1], metric: t[4], iface: t[7], state: t[3]}, line, raw, 'Linux');
            continue;
          }
          if (t.length === 5 && /^\d+$/.test(t[4])) {
            add(network(t[0], t[1]), {via: t[2], iface: t[3], metric: t[4], scope: table}, line, raw, 'Windows');
            continue;
          }
          if (t.length === 4 && (table || /^(?:Default|既定|デフォルト|\d+)$/i.test(t[3]))) {
            add(network(t[0], t[1]), {via: t[2], metric: t[3], scope: '固定'}, line, raw, 'Windows');
            continue;
          }
        }
        if (/^\d+\s+\d+\s+\S*:\S*\/\d+/.test(s) && t.length <= 4) {
          const data = {iface: t[0], metric: t[1], scope: table};
          if (t[3]) add(network(t[2]), {...data, via: t[3]}, line, raw, 'Windows');
          else win6 = {net: network(t[2]), data, line, raw};
          continue;
        }
        const head = s.match(/^([A-Za-z][A-Za-z0-9*+%>-]*(?:\s+(?:IA|E[12]|N[12]|L[12]|EX|su|ia|[12]))?)\s+([a-f\d:.]+(?:\/\d+)?)(?:\s+|$)(.*)$/i);
        if (head && !/^(?:local|broadcast|multicast|unicast|throw|blackhole|unreachable|prohibit|nat|anycast)$/i.test(head[1])) {
          let [, proto, dest, tail] = head;
          const mask = tail.match(/^(\d+\.\d+\.\d+\.\d+)(?:\s+|$)/);
          if (mask) tail = tail.slice(mask[0].length);
          if (!mask && !dest.includes('/') && address(dest)?.width === 32) {
            const major = majorNetwork(dest);
            if (subnet && major === majorNetwork(subnet.base)) dest += '/' + subnet.bits;
            else if (dest === '0.0.0.0') dest += '/0';
            else if (dest === major.split('/')[0]) dest = major;
            else if (!/^L$/i.test(proto)) warn(line, raw, 'マスク省略のため /32 として判定しました');
          }
          const net = network(dest, mask?.[1]);
          if (!net) { warn(line, raw, '宛先またはマスクが不正です'); continue; }
          const metric = tail.match(/^\[(\d+\/\d+)\]\s*/);
          if (metric) tail = tail.slice(metric[0].length);
          current = {net, proto: proto.replace(/\s+/g, ' '), metric: metric?.[1] || '', line, raw};
          if (!tail) pending = current;
          else parsePath(current, tail, line, null, raw, add, warn);
          continue;
        }
        if (/^(?:default|local|broadcast|multicast|unicast|throw|blackhole|unreachable|prohibit|nat|anycast)\b/i.test(s) || /\s(?:dev|via|proto|nexthop|table|metric)\s/.test(s)) {
          if (/\snexthop\s/.test(s)) {
            const [base, ...hops] = s.split(/\s+(?=nexthop\s)/);
            for (const hop of hops) parseLinux(base + ' ' + hop, family, line, raw, add, warn);
          } else if (lines[i + 1]?.trim().startsWith('nexthop ')) {
            linux = {head: s, raw};
          } else parseLinux(s, family, line, raw, add, warn);
          continue;
        }
        if (lines[i + 1]?.trim().startsWith('nexthop ') && network(s)) {
          linux = {head: s, raw};
          continue;
        }
        if (raw.includes(',') || raw.includes('\t')) {
          parseDelimited(raw, {sep: raw.includes(',') ? ',' : '\t'}, line, add, warn);
        } else if (network(t[0]) && t.length <= 4) {
          add(network(t[0]), {via: t[1] || '', iface: t[2] || '', metric: t[3] || ''}, line, raw, '汎用');
        } else warn(line, raw);
      }
      flush();
    }
    return {routes, warnings, formats: [...formats]};
  }

  function majorNetwork(ip) {
    const first = +ip.split('.')[0];
    return network(ip + '/' + (first < 128 ? 8 : first < 192 ? 16 : 24))?.cidr || '';
  }

  function parsePath(base, tail, line, parent, raw, add, warn) {
    const origin = parent ? parent.raw + '\n' + raw : raw;
    const {net, proto} = base;
    let metric = base.metric;
    const prefix = tail.match(/^\[(\d+\/\d+)\]\s*/);
    if (prefix) {
      metric = prefix[1];
      tail = tail.slice(prefix[0].length);
    }
    const via = tail.match(/^via\s+([^,\s]+)\s*,?\s*(.*)/i);
    const direct = tail.match(/^is (directly connected|a summary|directly attached)\s*,?\s*(.*)/i);
    if (!via && !direct) return warn(line, origin, '経路の続きが不明です');
    let hop = via ? via[1] : direct[1] === 'a summary' ? '集約' : '直結';
    let rest = (via || direct)[2];
    const priority = rest.match(/\s*\[(\d+\/\d+)\]\s*$/);
    if (priority) {
      metric = [metric, '[' + priority[1] + ']'].filter(Boolean).join(' ');
      rest = rest.slice(0, priority.index);
    }
    let iface = '', state = '';
    const recursive = rest.match(/^\(recursive via\s+([^,\s)]+)(?:,\s*([^)]+))?\)\s*,?\s*/i);
    if (recursive) {
      state = 'recursive via ' + gateway(recursive[1]);
      iface = recursive[2] || '';
      rest = rest.slice(recursive[0].length);
    }
    const age = /^(?:\d+:\d\d:\d\d(?:\.\d+)?|(?:\d+[ymwdhs])+(?:\d+:\d\d:\d\d)?|never|permanent)$/i;
    for (const part of rest.split(',').map(v => v.trim()).filter(Boolean)) {
      if (age.test(part)) continue;
      if (/^(?:directly connected|receive|connected|local)$/i.test(part)) {
        iface = hop; hop = '直結';
      } else if (/^(?:tag |weight |recursive |inactive|distance |external )/i.test(part) || iface) {
        state = [state, part].filter(Boolean).join(', ');
      } else iface = part;
    }
    if (via && !address(hop.split('%')[0]) && !iface && !/^[\d.:]+$/.test(hop)) {
      iface = hop;
      hop = /^null\d*$/i.test(iface) ? '破棄' : '直結';
    }
    if (/^Null\d*$/i.test(iface) && hop === '直結') hop = '破棄';
    add(net, {via: hop, iface, proto, metric, state}, line, origin, 'Cisco / FortiGate');
  }

  function parseLinux(s, family, line, raw, add, warn) {
    const t = s.split(/\s+/);
    const types = ['local','broadcast','multicast','unicast','throw','blackhole','unreachable','prohibit','nat','anycast'];
    const type = types.includes(t[0]) ? t.shift() : '';
    const dest = t.shift();
    const get = key => t.includes(key) ? t[t.indexOf(key) + 1] || '' : '';
    const via = ['inet','inet6'].includes(get('via')) ? get(get('via')) : get('via');
    if (t.some(x => ['via','dev','metric','proto','table','weight'].includes(x) && !get(x)) ||
        (via && !address(via.split('%')[0])) || (!type && !via && !get('dev') && !get('nhid'))) {
      return warn(line, raw, 'Linux 経路の書式を確認してください');
    }
    const ipv6 = via ? via.includes(':') : family === 6 || get('src').includes(':');
    const net = network(dest === 'default' ? (ipv6 ? '::/0' : '0.0.0.0/0') : dest);
    const metric = [get('metric'), get('weight') && 'weight ' + get('weight')].filter(Boolean).join(' ');
    const state = [type, ...['src','scope','pref','nhid','mtu'].map(k => get(k) && k + ' ' + get(k)),
      ...['linkdown','onlink','dead'].filter(k => t.includes(k))].filter(Boolean).join(' ');
    const table = get('table');
    add(net, {via: via || (get('dev') ? '直結' : ''), iface: get('dev'), proto: get('proto'), metric, state,
      scope: table === 'main' || table === '254' ? '' : table}, line, raw, 'Linux');
  }

  const aliases = {
    dest: ['prefix','cidr','destination','destinationprefix','network','宛先','宛先ネットワーク','プレフィックス'],
    mask: ['mask','netmask','マスク'], via: ['via','gateway','nexthop','target','ネクストホップ','ゲートウェイ'],
    iface: ['if','dev','interface','interfacealias','ifindex','インターフェース','インターフェイス'],
    proto: ['protocol','proto','type','プロトコル'], metric: ['metric','routemetric','ad/metric','メトリック'],
    scope: ['vrf','table','routetableid','テーブル'], state: ['state','status','状態']
  };
  function cells(s, sep) {
    const result = [];
    let cell = '', quoted = false;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '"') {
        if (quoted && s[i + 1] === '"') { cell += '"'; i++; }
        else quoted = !quoted;
      } else if (s[i] === sep && !quoted) { result.push(cell.trim()); cell = ''; }
      else cell += s[i];
    }
    if (quoted) return [];
    result.push(cell.trim());
    return result;
  }
  function delimitedHeader(s) {
    if (!s.includes(',') && !s.includes('\t')) return null;
    const sep = s.includes(',') ? ',' : '\t';
    const names = cells(s, sep).map(c => c.toLowerCase().replace(/[ _-]/g, ''));
    const keys = names.map(n => Object.keys(aliases).find(k => aliases[k].includes(n)));
    return keys.includes('dest') ? {sep, keys} : null;
  }
  function parseDelimited(s, columns, line, add, warn) {
    const keys = columns.keys || ['dest','via','iface','metric','proto','scope','state'];
    const parts = cells(s, columns.sep);
    if (!parts.length || (columns.keys ? parts.length !== keys.length : parts.length > keys.length)) {
      return warn(line, s, '列数または引用符を確認してください');
    }
    const data = {};
    parts.forEach((v, i) => { if (keys[i]) data[keys[i]] = v; });
    const {dest, mask, ...rest} = data;
    add(network(dest, mask), rest, line, s, columns.sep === ',' ? 'CSV' : 'TSV');
  }

  function parseAWS(text, add, warn) {
    let root;
    try { root = JSON.parse(text); }
    catch { return warn(0, '', 'JSON の構文エラーです'); }
    const tables = root?.RouteTables ?? (Array.isArray(root) && root[0]?.Routes ? root : [root]);
    if (!Array.isArray(tables)) return warn(0, '', 'RouteTables が不正です');
    if (root?.NextToken || root?.AdditionalRoutesAvailable) warn(0, '', '未取得の経路があります。全件を取得してください');
    for (const table of tables) {
      const records = Array.isArray(table) ? table : table?.Routes;
      if (!Array.isArray(records)) { warn(0, '', 'AWS の Routes 配列が見つかりません'); continue; }
      for (const item of records) {
        const raw = JSON.stringify(item);
        const dest = item?.DestinationCidrBlock || item?.DestinationIpv6CidrBlock;
        const pl = item?.DestinationPrefixListId || item?.PrefixListId;
        const net = typeof dest === 'string' ? network(dest) :
          (typeof pl === 'string' && /^pl-[\w-]+$/.test(pl) ? {cidr: pl, width: 256, value: 0n, length: 0} : null);
        const target = ['GatewayId','NatGatewayId','TransitGatewayId','VpcPeeringConnectionId','EgressOnlyInternetGatewayId',
          'LocalGatewayId','CarrierGatewayId','CoreNetworkArn','VpcEndpointId','OdbNetworkArn','InstanceId','NetworkInterfaceId',
          'TransitGatewayRouteTableAnnouncementId'].map(k => item?.[k]).find(Boolean);
        const attachments = item?.TransitGatewayAttachments;
        if (!net || (attachments && !Array.isArray(attachments))) {
          warn(0, raw, 'AWS の経路を判別できません'); continue;
        }
        for (const a of attachments?.length ? attachments : [null]) {
          const data = {scope: table?.RouteTableId || '', proto: item.Type || item.Origin || '', state: item.State || '',
            via: a?.TransitGatewayAttachmentId || target || '', iface: a?.ResourceId || item.NetworkInterfaceId || ''};
          if (Object.values(data).some(v => typeof v !== 'string') || (!data.via && data.state !== 'blackhole')) {
            warn(0, raw, 'AWS のターゲットを判別できません'); continue;
          }
          add(net, data, 0, raw, 'AWS');
        }
      }
    }
  }

  function sortedByPrefix(a, b) {
    const x = a.net, y = b.net;
    return (a.scope === b.scope ? 0 : a.scope.localeCompare(b.scope, 'en', {numeric: true})) || x.width - y.width ||
      (x.value < y.value ? -1 : x.value > y.value ? 1 : x.length - y.length) || x.cidr.localeCompare(y.cidr);
  }
  const signature = (route, keys) => JSON.stringify(keys.map(k => route[k]));
  const values = (routes, key) => [...new Set(routes.map(r => r[key]))].sort();
  function compare(left, right, keys = Object.keys(fields)) {
    const groups = new Map();
    for (const [side, rows] of [['before', left], ['after', right]]) {
      for (const r of rows) {
        const id = JSON.stringify([r.scope, r.net.cidr]);
        if (!groups.has(id)) groups.set(id, {scope: r.scope, net: r.net, before: [], after: []});
        groups.get(id)[side].push(r);
      }
    }
    const results = [...groups.values()].sort(sortedByPrefix);
    for (const group of results) {
      const {before, after} = group;
      const a = new Set(before.map(r => signature(r, keys))), b = new Set(after.map(r => signature(r, keys)));
      group.kind = !before.length ? 'added' : !after.length ? 'removed' :
        a.size !== b.size || [...a].some(v => !b.has(v)) ? 'changed' : 'same';
      group.changed = group.kind === 'changed' ? keys.filter(k =>
        JSON.stringify(values(before, k)) !== JSON.stringify(values(after, k))) : [];
      if (group.kind === 'changed') {
        group.oldPaths = before.filter(r => !b.has(signature(r, keys)));
        group.newPaths = after.filter(r => !a.has(signature(r, keys)));
      }
    }
    return results;
  }

  const labels = {added: '追加', removed: '削除', changed: '変更', same: '一致'};
  function csv(rows) {
    const cell = s => '"' + String(s).replace(/^[\s]*[=+\-@＝＋－＠]/, m => "'" + m).replace(/"/g, '""') + '"';
    const line = parts => parts.map(cell).join(',');
    const keys = Object.keys(fields);
    const out = [line(['判定','テーブル','宛先','差分項目', ...['変更前','変更後'].flatMap(side => keys.map(k => side + ' ' + fields[k]))])];
    for (const r of rows) {
      const changed = r.kind === 'changed' ? r.changed.map(k => fields[k]).join(' / ') || '経路の組み合わせ' : '';
      const paths = [r.before, r.after].flatMap(side => keys.map(k => side.map(p => p[k] || '—').join('\n')));
      out.push(line([labels[r.kind], r.scope, r.net.cidr, changed, ...paths]));
    }
    return '\uFEFF' + out.join('\r\n') + '\r\n';
  }
  return {parse, compare, network, labels, fields, csv};
})();
if (typeof module !== 'undefined') module.exports = Routes;
