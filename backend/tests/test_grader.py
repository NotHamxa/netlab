from pathlib import Path

import pytest
import yaml

from app.assignment import load_assignments
from app.grader.engine import grade
from app.grader.validator import parse_topology, validate

LABS = Path(__file__).resolve().parents[1] / "labs"
labs = load_assignments(LABS)


def solution(lab_id: str) -> dict:
    return yaml.safe_load((LABS / "solutions" / f"{lab_id}.yaml").read_text())


@pytest.mark.parametrize("lab_id", sorted(labs))
def test_reference_solution_gets_full_marks(lab_id):
    report = grade(labs[lab_id], solution(lab_id), "simulate")
    failed = [c for c in report["checks"] if not c["passed"]]
    assert report["status"] == "done", report["logs"]
    assert not failed, failed
    assert report["score"] == report["maxScore"] > 0


@pytest.mark.parametrize("lab_id", sorted(labs))
def test_starter_topology_is_not_a_solution(lab_id):
    report = grade(labs[lab_id], labs[lab_id].starter_topology, "simulate")
    assert report["score"] < report["maxScore"]


def test_missing_return_route_is_diagnosed():
    topo = solution("lab1-static-routing")
    topo["nodes"]["h2"]["routes"] = []
    report = grade(labs["lab1-static-routing"], topo, "simulate")
    ping = next(c for c in report["checks"] if c["id"] == "ping-h1-h2")
    assert not ping["passed"]
    assert "reply" in ping["diagnosis"] and "h2 has no route" in ping["diagnosis"]
    assert ping["hint"]


def test_too_broad_firewall_rule_breaks_ping():
    topo = solution("lab3-firewall")
    topo["nodes"]["fw"]["firewall"] = [{"chain": "FORWARD", "action": "DROP", "src": "10.0.1.0/24"}]
    report = grade(labs["lab3-firewall"], topo, "simulate")
    by_id = {c["id"]: c for c in report["checks"]}
    assert by_id["ssh-office-blocked"]["passed"]
    assert not by_id["ping-office"]["passed"]
    assert "FORWARD rule" in by_id["ping-office"]["diagnosis"]


def test_validator_catches_common_mistakes():
    topo, issues = parse_topology(
        """
networks:
  lan1: { subnet: 10.0.1.0/24 }
  lan2: { subnet: 10.0.2.0/24 }
nodes:
  a: { interfaces: [{ network: lan1, ip: 10.0.1.5/24 }], routes: [{ to: default, via: 10.0.9.1 }] }
  b: { interfaces: [{ network: lan1, ip: 10.0.1.5/24 }] }
  c: { interfaces: [{ network: lan2, ip: 10.0.3.5/24 }] }
  d: { interfaces: [{ network: lan1, ip: 10.0.1.255/24 }] }
"""
    )
    assert topo and not issues
    codes = {i.code for i in validate(topo, labs["lab1-static-routing"])}
    assert {"duplicate-ip", "unreachable-next-hop", "wrong-subnet", "reserved-ip", "missing-node"} <= codes


def test_syntax_and_schema_errors():
    assert parse_topology("nodes: [")[1][0].code == "syntax"
    _, issues = parse_topology({"nodes": {"h1": {"interfaces": [{"network": "x", "ip": "999.1.1.1/24"}]}}})
    assert issues and issues[0].code == "schema"
