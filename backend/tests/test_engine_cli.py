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


def test_switch_learns_macs_and_vlans_isolate():
    topo = solved("lab4-vlans")
    net = Network(topo)
    assert net.ping("PC1", A("10.0.10.12"), 1)[0].status == "reply"
    learned = net.mac_table["S1"]
    assert {vlan for vlan, _ in learned} == {10}
    # a PC in VLAN 20 using an address from VLAN 10's subnet cannot reach VLAN 10 directly
    topo.devices["PC3"].host.ip.address = "10.0.10.99"
    net2 = Network(topo)
    assert all(r.status == "timeout" for r in net2.ping("PC3", A("10.0.10.11"), 2))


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
    sw = type_commands(topo, "S1", "en\nconf t\nint fa0/5\nswitchport access vlan 30\nend\nsh vlan br")
    assert "Creating vlan 30" in sw[3]
    assert "Fa0/5" in sw[-1].split("30   VLAN0030")[1]


def test_router_on_a_stick_needs_encapsulation_first():
    topo = Topology.model_validate({"devices": {"R1": {"type": "router"}}})
    out = type_commands(topo, "R1", "en\nconf t\nint g0/0.10\nip address 10.0.10.1 255.255.255.0")
    assert "802.1Q" in out[-1]
    type_commands(topo, "R1", "en\nconf t\nint g0/0.10\nencapsulation dot1Q 10\nip address 10.0.10.1 255.255.255.0")
    assert topo.devices["R1"].router.interfaces["GigabitEthernet0/0.10"].vlan == 10


def test_pc_command_prompt():
    topo = solved("lab1-first-network")
    factory = session.factory("pc-test", topo)
    assert "10.0.1.10" in pc.run(factory, "PC1", "ipconfig")
    trace = pc.run(factory, "PC1", "tracert 10.0.2.10")
    assert "10.0.1.1" in trace and "Trace complete." in trace
    assert "10.0.1.1" in pc.run(factory, "PC1", "arp -a")
    assert pc.run(factory, "PC1", "dir") == "Invalid Command."
