from fastapi.testclient import TestClient

from app.main import app
from tests.helpers import solved


def test_api_flow():
    with TestClient(app) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert len(client.get("/api/labs").json()) == 4
        lab = client.get("/api/labs/lab1-first-network").json()
        assert lab["starterTopology"] and lab["checks"]
        sheet = lab["cheatSheet"]  # cables, then each device's commands in order, then the PCs
        assert len(sheet["cables"]) == 5 and sheet["devices"][0]["device"] == "R1"
        assert sheet["devices"][0]["commands"][:2] == ["enable", "configure terminal"] and sheet["devices"][0]["note"]
        assert [h["device"] for h in sheet["hosts"]] == ["PC1", "PC2", "PC3"]
        assert all(client.get(f"/api/labs/{lab_id}").json()["cheatSheet"]["devices"] for lab_id in ("lab2-static-routing", "lab3-acl", "lab4-dhcp"))

        topo = solved("lab1-first-network").dump()
        assert client.post("/api/validate", json={"labId": "lab1-first-network", "topology": topo}).json()["ok"]

        # console: router CLI changes the topology and returns it
        r = client.post("/api/console", json={"sessionId": "t1", "topology": topo, "device": "R1", "line": "enable"}).json()
        assert r["prompt"] == "R1#"
        r = client.post("/api/console", json={"sessionId": "t1", "topology": topo, "device": "R1", "line": "conf t", "state": r["state"]}).json()
        r = client.post("/api/console", json={"sessionId": "t1", "topology": topo, "device": "R1", "line": "hostname CORE", "state": r["state"]}).json()
        assert r["renamed"] == "CORE" and "CORE" in r["topology"]["devices"] and r["prompt"] == "CORE(config)#"
        # console: PC command prompt
        out = client.post("/api/console", json={"sessionId": "t1", "topology": topo, "device": "PC1", "line": "ping 10.0.2.10"}).json()
        assert "Pinging 10.0.2.10" in out["output"]

        pdu = client.post("/api/pdu", json={"sessionId": "t2", "topology": topo, "from": "PC1", "to": "PC3"}).json()
        assert pdu["events"] and pdu["events"][0]["kind"] in ("ARP", "ICMP")
        assert pdu["path"][0] == "PC1"

        quick = client.post("/api/labs/lab1-first-network/simulate", json={"topology": topo}).json()
        assert quick["score"] == quick["maxScore"]

        sub = client.post("/api/submissions", json={"labId": "lab1-first-network", "topology": topo,
                                                    "studentName": "Test Student", "mode": "simulate"}).json()
        done = client.get(f"/api/submissions/{sub['id']}").json()
        assert done["status"] == "done" and done["score"] == done["maxScore"]
        assert "Test Student" in client.get("/api/submissions/export.csv").text
