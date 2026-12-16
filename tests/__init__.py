# Dữ liệu test nằm trong thư mục tạm, không bao giờ đụng ~/.yt2sc thật.
import os
import tempfile

os.environ["YT2SC_HOME"] = tempfile.mkdtemp(prefix="yt2sc-test-")
