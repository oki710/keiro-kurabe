const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parse, network, compare, csv} = require('../engine');

function read(text) {
  const result = parse(text);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.routes.length);
  return result.routes;
}
function diff(a, b, keys) {
  return compare(read(a), read(b), keys);
}

test('CIDR normalization, contiguous netmasks and invalid inputs', () => {
  assert.equal(network('203.0.113.254', '255.255.255.128').cidr, '203.0.113.128/25');
  assert.equal(network('192.0.2.0/0').cidr, '0.0.0.0/0');
  assert.equal(network('192.0.2.4').cidr, '192.0.2.4/32');
  assert.equal(network('2001:DB8:00:0:0000:ABCD:1:1/65').cidr, '2001:db8::/65');
  assert.equal(network('::ffff:192.0.2.1').cidr, '::ffff:c000:201/128');
  assert.equal(network('::/0').cidr, '::/0');
  assert.equal(network('10.0.0.0','255.1.0.0'), null);
  for (const v of ['10.0.0.1/33','300.0.0.1','1.2.3.4/','1.2.3.4/2/3','1.2.3.4/01','fc00::a::b','1:2:3','::/129',':::', 'not an IP']) {
    assert.equal(network(v), null, v);
  }
});

test('numeric address order, prefix lengths and duplicates', () => {
  const a = '192.0.2.5\n10.0.0.0/8\n2.0.0.0/8\n10.0.0.0/24\n::/0\n10.0.0.0/8';
  assert.deepEqual(diff(a,a).map(x => x.net.cidr), ['2.0.0.0/8','10.0.0.0/8','10.0.0.0/24','192.0.2.5/32','::/0']);
  assert.equal(diff('10.0.0.0/8\n10.0.0.0/8','10.0.0.0/8')[0].kind, 'same');
});

test('IOS ignores command, codes, age and ECMP order, recognizes inherited mask', () => {
  const a = [
    'R1#show ip route',
    'Codes: C - connected, S - static',
    '       O - OSPF, IA - OSPF inter area',
    '       * - candidate default',
    'Gateway of last resort is 192.0.2.1 to network 0.0.0.0',
    '     10.0.0.0/24 is subnetted, 2 subnets',
    'O IA 10.1.0.0 [110/20] via 192.0.2.1, 00:03:01, GigabitEthernet0/0',
    '              [110/20] via 192.0.2.2, 1w0d, Gi0/1',
    'C    10.2.0.0 is directly connected, Gi0/2',
    'R1#'
  ].join('\r\n');
  const b = [
    'C 10.2.0.0/24 is directly connected, Gi0/2',
    'O IA 10.1.0.0/24 [110/20] via 192.0.2.2, 6d12h, Gi0/1',
    '                 [110/20] via 192.0.2.1, 1w2d, GigabitEthernet0/0'
  ].join('\n');
  assert.deepEqual(diff(a,b).map(g => g.kind), ['same','same']);
  const changed = diff(a,b.replace('192.0.2.2','192.0.2.3'))[0];
  assert.deepEqual(changed.changed, ['via']);
  assert.equal(changed.newPaths.length, 1);
  assert.equal(diff(a,b.split('\n').slice(0,2).join('\n'))[0].kind, 'changed');
});

test('multiline IOS / IPv6 and ASA route masks', () => {
  const routes = read('O E2 198.51.100.0/24\n    [110/12] via 192.0.2.8, 01:02:03, Gi1\nC   2001:DB8:1::/64 [0/0]\n   via Gi0/0, directly connected\nO   2001:db8:2::/64 [110/2]\n  via FE80:0000::1, Gi0/1');
  assert.equal(routes[0].metric, '110/12');
  assert.equal(routes[1].iface, 'Gi0/0');
  assert.equal(routes[2].via, 'fe80::1');
  const asa = 'asa# show route\nS* 0.0.0.0 0.0.0.0 [1/0] via 192.0.2.1, outside\nC 192.0.2.0 255.255.255.0 is directly connected, inside';
  assert.deepEqual(read(asa).map(r => r.net.cidr), ['0.0.0.0/0','192.0.2.0/24']);
});

test('VRFs, route flags, FortiGate priority and multiple paths', () => {
  const a = 'Routing table for VRF=0\nS* 0.0.0.0/0 [10/0] via 192.0.2.1, port1, [2/0]\n   [10/0] via 192.0.2.2, port2, [1/0]\nRouting table for VRF=5\nS* 0.0.0.0/0 [10/0] via 192.0.2.3, port3';
  const b = a.replace('[2/0]', '[1/0]');
  assert.deepEqual(diff(a,b).map(x => [x.scope, x.kind]), [['0','changed'],['5','same']]);
  assert.equal(read(a)[0].iface, 'port1');
  assert.equal(diff(a,b,['via','iface'])[0].kind, 'same');
});

test('Windows route print in Japanese and English, persistent routes and IPv6', () => {
  const text = [
    'インターフェイス一覧','  11...00 11 22 33 44 55 ......Test','=======================',
    'IPv4 ルート テーブル','アクティブ ルート:','ネットワーク宛先        ネットマスク          ゲートウェイ       インターフェイス メトリック',
    '0.0.0.0  0.0.0.0  192.0.2.1  192.0.2.5  25',
    '192.0.2.0  255.255.255.0 リンク上 192.0.2.5 281',
    '固定ルート:', '  ネットワーク アドレス          ネットマスク  ゲートウェイ アドレス  メトリック',
    '0.0.0.0 0.0.0.0 192.0.2.1 既定','IPv6 Route Table','Active Routes:',
    ' If Metric Network Destination      Gateway','11  256 ::/0      fe80::1','11 256 2001:db8:ffff:1111:ffff:2222:bbbb:eeee/128','     On-link',
    'Persistent Routes:', '  None'
  ].join('\r\n');
  const r = read(text);
  assert.equal(r.length, 5);
  assert.equal(r[1].via, '直結');
  assert.equal(r[2].scope, '固定');
  assert.equal(r[3].via, 'fe80::1');
  assert.equal(r[4].via, '直結');
});

test('Linux default, tables, route types, multipath weight and route -n', () => {
  const a = 'ip -6 route show\ndefault via fe80::1 dev eth0 proto ra metric 100 expires 91sec pref medium\nblackhole 2001:db8:beef::/48 table 42 metric 4\nip route\ndefault proto static metric 20\n nexthop via 192.0.2.1 dev eth0 weight 1\n nexthop via 192.0.2.2 dev eth1 weight 2';
  const r = read(a);
  assert.equal(r[0].net.cidr, '::/0');
  assert.equal(r[1].state, 'blackhole');
  assert.equal(r[1].scope, '42');
  assert.equal(r.length, 4);
  assert.equal(r[2].net.cidr, '0.0.0.0/0');
  assert.equal(diff(a,a.replace('91sec','42sec')).every(g => g.kind === 'same'), true);
  assert.equal(diff(a,a.replace('weight 1','weight 9'))[0].kind, 'changed');
  assert.equal(read('192.0.2.0 0.0.0.0 255.255.255.0 U 0 0 0 eth0')[0].iface, 'eth0');
});

test('AWS CLI handles multiple VPC tables, IPv6, prefix lists, TGW attachments and blackhole', () => {
  const vpc = JSON.stringify({RouteTables:[{RouteTableId:'rtb-a',Routes:[
    {DestinationCidrBlock:'192.0.2.0/24',GatewayId:'local',State:'active',Origin:'CreateRouteTable'},
    {DestinationPrefixListId:'pl-test',GatewayId:'vpce-example',State:'active'}
  ]},{RouteTableId:'rtb-b',Routes:[{DestinationIpv6CidrBlock:'::/0',TransitGatewayId:'tgw-example',State:'active'}]}]});
  assert.equal(read(vpc)[2].scope, 'rtb-b');
  assert.equal(read(vpc)[1].net.cidr, 'pl-test');
  const tgw = {Routes:[{DestinationCidrBlock:'0.0.0.0/0',Type:'static',State:'active',
    TransitGatewayAttachments:[{TransitGatewayAttachmentId:'tgw-attach-1'},{TransitGatewayAttachmentId:'tgw-attach-2'}]}]};
  const a = JSON.stringify(tgw);
  assert.equal(read(a).length, 2);
  tgw.Routes[0].State = 'blackhole';
  tgw.Routes[0].TransitGatewayAttachments = [];
  assert.deepEqual(diff(a,JSON.stringify(tgw))[0].changed,['via','state']);
  assert.equal(parse(JSON.stringify({...tgw,AdditionalRoutesAvailable:true})).warnings.length, 1);
  for (const bad of ['{', '[{}]', '{"Routes":[null]}','{"Routes":[{"DestinationCidrBlock":4}]}']) {
    assert.ok(parse(bad).warnings.length);
  }
});

test('generic CSV, TSV, PowerShell CSV, quoted fields and formula-safe export', () => {
  const a = '\uFEFF"DestinationPrefix","NextHop","InterfaceAlias","RouteMetric","Protocol"\r\n"10.0.0.0/8","192.0.2.1","dev, 1","12","Static"';
  const b = '宛先\tネクストホップ\tインターフェース\tメトリック\tプロトコル\n10.0.0.0/8\t192.0.2.1\tdev, 1\t12\tStatic';
  assert.equal(diff(a,b)[0].kind, 'same');
  const file = csv(diff('192.0.2.0/24,=bad,+bad,0,static,@bad', '10.0.0.0/8,192.0.2.2'));
  assert.ok(file.startsWith('\uFEFF'));
  assert.ok(file.includes("'=bad") && file.includes("'+bad") && file.includes("'@bad"));
});

test('changes use the path as a unit and can be filtered by field', () => {
  const a = '192.0.2.0/24 192.0.2.1 eth1\n192.0.2.0/24 192.0.2.2 eth2\n10.1.0.0/16';
  const b = '192.0.2.0/24 192.0.2.1 eth2\n192.0.2.0/24 192.0.2.2 eth1\n10.2.0.0/16';
  assert.deepEqual(diff(a,b).map(r => r.kind), ['removed','added','changed']);
  assert.equal(diff(a,b,['via'])[2].kind, 'same');
  assert.equal(diff(a,b,[])[2].kind, 'same');
});

test('malformed and incomplete lines remain visible', () => {
  for (const s of ['S 10.0.0.0/8','10.0.0.0/35','default via','10.0.0.0/8 via 999.0.0.1',
    'not a route','<script>bad()</script>','S 10.0.0.0/8 [1/0] via 999.0.0.1', 'dest,via\nx,y',
    'O 198.51.100.0/24 [110/20]\n  ???']) {
    const result = parse(s);
    assert.ok(result.warnings.length > 0, s);
    assert.equal(result.routes.length,0,s);
  }
});

test('NX-OS tracks VRF, next-hop VRF and best path flags, omitting uptime', () => {
  const a = [
    'leaf1# show ip route vrf red','IP Route Table for VRF "red"',
    "'*' denotes best ucast next-hop", "'%<string>' in via output denotes VRF <string>",
    '10.1.0.0/16, ubest/mbest: 2/0',
    '  *via 192.0.2.1%blue, Eth1/3, [20/0], 00:10:56, bgp-64512, external, tag 100',
    '  *via 192.0.2.2, Eth1/4, [20/0], 00:11:30, bgp-64512, external',
    '0.0.0.0/0, ubest/mbest: 1/0', ' *via 192.0.2.10, [1/0], 4w1d, static'
  ].join('\n');
  const routes = read(a);
  assert.equal(routes.length, 3);
  assert.equal(routes[0].scope, 'red');
  assert.equal(routes[0].via, '192.0.2.1%blue');
  assert.equal(routes[2].metric, '1/0');
  assert.equal(diff(a,a.replace('00:10:56','00:40:11'))[1].kind,'same');
  assert.deepEqual(diff(a,a.replace('%blue','%green'))[1].changed,['via']);
});

test('Junos standard table groups alternatives without comparing ages', () => {
  const a = [
    'router> show route','inet.0: 3 destinations, 4 routes (3 active, 0 holddown, 0 hidden)',
    '+ = Active Route, - = Last Active, * = Both',
    '0.0.0.0/0       *[Static/5] 2w4d 12:55:00',
    '                   > to 192.0.2.1 via ge-0/0/0.0',
    '                 [OSPF/10] 00:31:08, metric 20',
    '                   > to 192.0.2.2 via ge-0/0/1.0',
    '192.0.2.0/24    *[Direct/0] 02:10:22',
    '                   > via ge-0/0/1.0',
    '198.51.100.0/24 *[BGP/170] 01:08:57, localpref 100',
    '                      AS path: 64512 I, validation-state: unverified',
    '                    > to 192.0.2.1 via ge-0/0/0.0'
  ].join('\n');
  const r = read(a);
  assert.equal(r.length,4);
  assert.equal(r[1].metric,'10/20');
  assert.equal(r[2].via,'直結');
  assert.deepEqual(diff(a,a.replace('2w4d','3w0d').replace('64512','64513')).map(x=>x.kind),['same','same','changed']);
});

test('recursive FortiGate BGP, extra line breaks on IOS and empty last TSV cell', () => {
  const bgp = read('B 10.0.0.0/8 [20/0] via 203.0.113.1 (recursive via 192.0.2.1, port1), 01:02:03, [1/0]')[0];
  assert.equal(bgp.iface, 'port1');
  assert.equal(bgp.state, 'recursive via 192.0.2.1');
  assert.equal(read('O 10.1.0.0/16\n [110/3]\n via 192.0.2.1, Gi0/1')[0].metric,'110/3');
  assert.equal(read('prefix\tvia\tinterface\n10.0.0.0/8\t192.0.2.1\t')[0].iface,'');
});
