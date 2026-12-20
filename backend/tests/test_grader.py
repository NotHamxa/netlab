import pytest

from app.grader.engine import grade
from app.grader.validator import parse_topology, validate
from tests.helpers import labs, solved, type_commands


@pytest.mark.parametrize("lab_id", sorted(labs))
def test_reference_solution_gets_full_marks(lab_id):
    report = grade(labs[lab_id], solved(lab_id).dump(), "simulate")
    failed = [(c["id"], c["message"]) for c in report["checks"] if not c["passed"]]
    assert report["status"] == "done", report["logs"]
    assert not failed, failed
    assert report["score"] == report["maxScore"] > 0


@pytest.mark.parametrize("lab_id", sorted(labs))
def test_starter_is_not_a_solution(lab_id):
    report = grade(labs[lab_id], labs[lab_id].starter_topology, "simulate")
    assert report["score"] < report["maxScore"]


def by_id(report):
    return {c["id"]: c for c in report["checks"]}


def test_forgotten_no_shutdown_is_explained():
    topo = solved("lab1-first-network")
    type_commands(topo, "R1", "en\nconf t\nint g0/1\nshutdown\nend")
    checks = by_id(grade(labs["lab1-first-network"], topo.dump(), "simulate"))
    assert not checks["r1-g01"]["passed"] and "down" in checks["r1-g01"]["message"]
    assert not checks["ping-across"]["passed"]
    assert checks["ping-same-lan"]["passed"]


def test_acl_without_permit_any_blocks_everything():
    topo = solved("lab3-acl", skip_devices=("FW",))
    type_commands(topo, "FW", """
enable
conf t
access-list 110 deny tcp 10.0.1.0 0.0.0.255 host 10.0.3.10 eq 22
interface g0/0
ip access-group 110 in
end""")
    checks = by_id(grade(labs["lab3-acl"], topo.dump(), "simulate"))
    assert checks["ssh-office"]["passed"]
    assert not checks["ping-office"]["passed"]
    assert "implicit" in (checks["ping-office"]["diagnosis"] or "")
    assert checks["ssh-admin"]["passed"]


def test_missing_trunk_breaks_inter_vlan_routing():
    topo = solved("lab4-vlans")
    type_commands(topo, "S1", "en\nconf t\nint g0/1\nswitchport mode access\nend")
    checks = by_id(grade(labs["lab4-vlans"], topo.dump(), "simulate"))
    assert checks["same-vlan"]["passed"]
    assert not checks["inter-vlan"]["passed"]
    assert not checks["trunk"]["passed"]


def test_static_route_missing_on_middle_router():
    topo = solved("lab2-static-routing")
    type_commands(topo, "R2", "en\nconf t\nno ip route 192.168.3.0 255.255.255.0 10.0.23.2\nend")
    checks = by_id(grade(labs["lab2-static-routing"], topo.dump(), "simulate"))
    assert not checks["ping-13"]["passed"]
    assert "R2" in checks["ping-13"]["diagnosis"] and "no route" in checks["ping-13"]["diagnosis"]


def test_validator_flags_structural_errors_and_hints():
    topo, issues = parse_topology({
        "devices": {"A": {"type": "pc", "host": {"ip": {"address": "10.0.0.5", "mask": "255.255.255.0", "gateway": "10.9.9.9"}}},
                    "B": {"type": "pc", "host": {"ip": {"address": "10.0.0.5", "mask": "255.255.255.0"}}},
                    "R": {"type": "router", "router": {"interfaces": {"GigabitEthernet0/0": {"ip": "10.0.0.1", "mask": "255.255.255.0"}}}}},
        "links": [{"a": {"device": "A", "port": "FastEthernet0"}, "b": {"device": "R", "port": "GigabitEthernet0/9"}}],
    })
    assert topo and not issues
    found = {i.code: i.level for i in validate(topo)}
    assert found["unknown-port"] == "error"
    assert found["duplicate-ip"] == "warning"
    assert found["gateway-outside"] == "warning"
    assert found["shutdown"] == "warning"


def test_schema_errors():
    _, issues = parse_topology({"devices": {"1bad": {"type": "pc"}}})
    assert issues and issues[0].code == "schema"
    assert parse_topology("devices: [")[1][0].code == "syntax"
