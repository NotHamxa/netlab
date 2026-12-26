from ipaddress import IPv4Address as A

from app.net import pc, session
from app.net.engine import Network
from app.net.model import Topology
from tests.helpers import solved, type_commands


def test_first_ping_through_router_times_out_then_replies():
    net = Network(solved("lab1-first-network"))
    results = net.ping("PC1", A("10.0.2.10"), 4)
    assert results[0].status == "timeout" and "ARP" in results[0].reason
    assert [r.status for r in results[1:]] == ["reply"] * 3
    assert results[1].ttl == 127  # Windows TTL 128 minus one router hop


def test_switch_learns_macs_then_forwards():
    net = Network(solved("lab1-first-network"))
    first = net.ping_once("PC1", A("10.0.1.11"))
    arp = next(e for e in net.flow_events(first.flow) if e.kind == "ARP" and e.to_device == "S1")
    assert "broadcast: flooded" in arp.result  # nobody known yet: the ARP request goes out of every other port
    assert {short for short in net.mac_table["S1"].values()} >= {"FastEthernet0/1", "FastEthernet0/2"}
    second = net.ping_once("PC1", A("10.0.1.11"))
    hops = [e.result for e in net.flow_events(second.flow) if e.to_device == "S1"]
    assert second.status == "reply" and all("forwarded" in r for r in hops)

def test_acl_counters_and_unreachable():
    topo = solved("lab3-acl")
    factory = session.factory("acl-test", topo)
    out = pc.run(factory, "PC1", "ping 10.0.3.10")
    assert "Reply from 10.0.3.10" in out
    net = factory()
    assert net.tcp_connect("PC1", A("10.0.3.10"), 22).status == "filtered"
    acl_out = type_commands(topo, "FW", "en\nshow access-lists", session_id="acl-test")[-1]
    assert "match(es)" in acl_out and "deny tcp 10.0.1.0 0.0.0.255 host 10.0.3.10 eq 22" in acl_out


def test_ios_cli_abbreviations_errors_and_modes():
    topo = Topology.model_validate({"devices": {"R1": {"type": "router"}, "S1": {"type": "switch"}}})
    out = type_commands(topo, "R1", "en\nconf t\nintrface g0/0\nint g0/9\nint g0/0\nip address 10.0.0.1 255.255.255.0\nno shut\nexit\nhostname EDGE\ndo show ip interface brief")
    assert "Invalid input" in out[2] and "^" in out[2]
    assert "Invalid input" in out[3]
    assert "EDGE" in topo.devices and "R1" not in topo.devices
    assert "10.0.0.1" in out[-1] and "down" in out[-1]  # no cable: down, not administratively down
    sw = type_commands(topo, "S1", "en\nconf t\ninterface range fa0/1 - 3\nshutdown\nswitchport mode trunk\nend\nsh ip int br")
    assert "not simulated" in sw[4]
    assert topo.devices["S1"].switch.ports["FastEthernet0/3"].shutdown
    assert "administratively down" in sw[-1].splitlines()[3]


def test_pc_command_prompt():
    topo = solved("lab1-first-network")
    factory = session.factory("pc-test", topo)
    assert "10.0.1.10" in pc.run(factory, "PC1", "ipconfig")
    trace = pc.run(factory, "PC1", "tracert 10.0.2.10")
    assert "10.0.1.1" in trace and "Trace complete." in trace
    assert "10.0.1.1" in pc.run(factory, "PC1", "arp -a")
    assert pc.run(factory, "PC1", "dir") == "Invalid Command."
