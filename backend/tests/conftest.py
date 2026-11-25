import os
import tempfile

os.environ["NETLAB_DB"] = os.path.join(tempfile.mkdtemp(), "test.db")
