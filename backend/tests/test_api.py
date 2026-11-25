import yaml
from fastapi.testclient import TestClient

from app.main import app
from tests.test_grader import solution


def test_api_flow(tmp_path):
    with TestClient(app) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        labs = client.get("/api/labs").json()
        assert len(labs) == 3
        lab = client.get("/api/labs/lab1-static-routing").json()
        assert lab["starterTopology"] and lab["checks"][0]["id"]

        topo = solution("lab1-static-routing")
        assert client.post("/api/validate", json={"labId": "lab1-static-routing", "topology": topo}).json()["ok"]

        tr = client.post("/api/trace", json={"topology": topo, "from": "h1", "to": "h2"}).json()
        assert tr["ok"] and tr["forward"] == ["h1", "r1", "h2"] and tr["reply"] == ["h2", "r1", "h1"]

        quick = client.post("/api/labs/lab1-static-routing/simulate", json={"topology": topo}).json()
        assert quick["score"] == quick["maxScore"]

        sub = client.post("/api/submissions", json={
            "labId": "lab1-static-routing", "topology": topo, "studentName": "Test Student", "mode": "simulate",
        }).json()
        done = client.get(f"/api/submissions/{sub['id']}").json()  # background task ran with the request
        assert done["status"] == "done" and done["score"] == done["maxScore"]
        assert any(s["id"] == sub["id"] for s in client.get("/api/submissions?student=Test Student").json())
        assert "Test Student" in client.get("/api/submissions/export.csv").text
