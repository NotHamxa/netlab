import os
import tempfile

os.environ["NETLAB_DB"] = os.path.join(tempfile.mkdtemp(), "test.db")
os.environ["NETLAB_SKIP_DOCKER_CLEANUP"] = "1"  # never touch containers of a running server
