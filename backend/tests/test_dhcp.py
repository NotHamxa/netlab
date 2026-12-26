from app.grader.engine import grade
from app.grader.validator import validate
from app.net import ios, pc, session
from app.net.engine import Network
from app.net.model import Topology
from tests.helpers import labs, solved, type_commands


def by_id(report):
    return {c["id"]: c for c in report["checks"]}


# --- DHCP ---------------------------------------------------------------------------
def test_dhcp_leases_skip_excluded_addresses():
    topo = solved("lab4-dhcp")
    net = Network(topo)
    assert [net.leases[p].address for p in ("PC1", "PC2", "PC3")] == ["192.168.10.11", "192.168.10.12", "192.168.20.11"]
    assert net.leases["PC1"].gateway == "192.168.10.1"
    factory = session.factory("dhcp", topo)
    assert "192.168.10.11" in pc.run(factory, "PC1", "ipconfig /renew")
    binding = type_commands(topo, "R1", "en\nshow ip dhcp binding")[-1]
    assert "192.168.10.12" in binding and "Automatic" in binding


def test_dhcp_failures_say_why():
    topo = solved("lab4-dhcp", skip_devices=("R1",))
    assert "R1 has no DHCP pool for 192.168.10.0/24" in Network(topo).dhcp_errors["PC1"]
    assert any(i.code == "dhcp-failed" for i in validate(topo))
    checks = by_id(grade(labs["lab4-dhcp"], topo.dump(), "simulate"))
    assert not checks["pc1-lease"]["passed"] and "no DHCP pool" in checks["pc1-lease"]["diagnosis"]

    # a static address in the right subnet is not what the lab asks for
    topo = solved("lab4-dhcp")
    ip = topo.devices["PC1"].host.ip
    ip.dhcp, ip.address, ip.mask, ip.gateway = False, "192.168.10.50", "255.255.255.0", "192.168.10.1"
    checks = by_id(grade(labs["lab4-dhcp"], topo.dump(), "simulate"))
    assert not checks["pc1-lease"]["passed"] and "static" in checks["pc1-lease"]["message"]
    assert checks["across"]["passed"]


def test_dhcp_relay_with_helper_address():
    link = lambda a, ap, b, bp: {"a": {"device": a, "port": ap}, "b": {"device": b, "port": bp}}  # noqa: E731
    topo = Topology.model_validate({
        "devices": {"PC1": {"type": "pc", "host": {"ip": {"dhcp": True}}}, "R1": {"type": "router"}, "R2": {"type": "router"}},
        "links": [link("PC1", "FastEthernet0", "R1", "GigabitEthernet0/0"), link("R1", "GigabitEthernet0/1", "R2", "GigabitEthernet0/0")]})
    type_commands(topo, "R1", "en\nconf t\nint g0/0\nip add 10.1.0.1 255.255.255.0\nno shut\nip helper-address 10.9.0.2\n"
                              "int g0/1\nip add 10.9.0.1 255.255.255.252\nno shut")
    type_commands(topo, "R2", "en\nconf t\nint g0/0\nip add 10.9.0.2 255.255.255.252\nno shut\nexit\n"
                              "ip dhcp pool LAN\nnetwork 10.1.0.0 /24\ndefault-router 10.1.0.1")
    assert "no route there and back" in Network(topo).dhcp_errors["PC1"]
    type_commands(topo, "R2", "en\nconf t\nip route 10.1.0.0 255.255.255.0 10.9.0.1")
    assert Network(topo).leases["PC1"].address == "10.1.0.2"


# --- CLI ----------------------------------------------------------------------------
def test_show_run_filters():
    topo = solved("lab4-dhcp")
    out = type_commands(topo, "R1", "en\nshow run | include excluded\nshow run interface g0/1\nshow run | section dhcp pool\nshow ip interface g0/0")
    assert out[1].splitlines() == ["ip dhcp excluded-address 192.168.10.1 192.168.10.10", "ip dhcp excluded-address 192.168.20.1 192.168.20.10"]
    assert "192.168.20.1" in out[2] and "GigabitEthernet0/0" not in out[2]
    assert out[3].splitlines()[0] == "ip dhcp pool STAFF" and " default-router 192.168.20.1" in out[3]
    assert "Internet address is 192.168.10.1/24" in out[4]


def test_tab_and_question_mark():
    topo = solved("lab2-static-routing")
    before = topo.dump()
    assert ios.complete(topo, "R1", "sh", {"mode": "priv"}) == "show "
    assert ios.complete(topo, "R1", "show ip ro", {"mode": "priv"}) == "show ip route "
    assert ios.complete(topo, "R1", "c", {"mode": "priv"}) == "c"  # clear, configure, copy
    assert ios.complete(topo, "R1", "int g", {"mode": "config"}) == "int GigabitEthernet "
    helped = ios.run(topo, "R1", "ip ?", {"mode": "config"}, lambda: Network(topo))["output"]
    assert "route" in helped and "dhcp" in helped
    assert "pool" in ios.run(topo, "R1", "ip dhcp ?", {"mode": "config"}, lambda: Network(topo))["output"]
    assert ios.run(topo, "R1", "no ip route 192.168.3.0 255.255.255.0 10.0.12.2 ?", {"mode": "config"}, lambda: Network(topo))["output"].strip() == "<cr>"
    assert "static routes only" in ios.run(topo, "R1", "router ospf 1", {"mode": "config"}, lambda: Network(topo))["output"]
    assert topo.dump() == before  # looking for help never changes the configuration

def test_lab3_accepts_any_correct_placement():
    topo = solved("lab3-acl", skip_devices=("FW",))
    type_commands(topo, "FW", "en\nconf t\nip access-list extended SRV-IN\ndeny tcp 10.0.1.0 0.0.0.255 host 10.0.3.10 eq 22\n"
                              "permit ip any any\nint g0/2\nip access-group SRV-IN out")
    report = grade(labs["lab3-acl"], topo.dump(), "simulate")
    assert report["score"] == report["maxScore"]
    factory = session.factory("ssh-test", topo)
    assert "Connection timed out" in pc.run(factory, "PC1", "ssh -l admin 10.0.3.10")
    assert "Open" in pc.run(factory, "ADMIN", "ssh -l admin 10.0.3.10")
