"""
Arix Unified API — Official Python SDK (Zero External Dependencies)
Works across all 4 suites (Artifacts, Documents, Compute, Developer Tools) with one API key.
"""

import base64
import json
import urllib.error
import urllib.parse
import urllib.request


class ArixApiError(Exception):
    def __init__(self, message, status=500, code="API_ERROR", details=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.details = details


class ArixUnifiedClient:
    def __init__(self, base_url: str, api_key: str = "", timeout: int = 30):
        if not base_url:
            raise ValueError("base_url is required.")
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key.strip()
        self.timeout = timeout

    def _request(self, method: str, path: str, body=None):
        url = f"{self.base_url}{path}"
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                err = parsed.get("error", {})
                raise ArixApiError(
                    err.get("message", f"HTTP {e.code}"),
                    status=e.code,
                    code=err.get("code", "API_ERROR"),
                    details=err.get("details"),
                )
            except json.JSONDecodeError:
                raise ArixApiError(f"HTTP {e.code}: {raw}", status=e.code)

    def health(self):
        return self._request("GET", "/api/v1/health")

    def catalog(self, suite: str = None, q: str = None):
        params = {}
        if suite:
            params["suite"] = suite
        if q:
            params["q"] = q
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request("GET", f"/api/v1/catalog{qs}")

    def analytics(self):
        return self._request("GET", "/api/v1/analytics")

    def register(self, email: str, password: str, name: str = ""):
        res = self._request("POST", "/api/v1/auth/register", {"email": email, "password": password, "name": name})
        if res.get("apiKey"):
            self.api_key = res["apiKey"]
        return res

    def login(self, email: str, password: str):
        res = self._request("POST", "/api/v1/auth/login", {"email": email, "password": password})
        if res.get("apiKey"):
            self.api_key = res["apiKey"]
        return res

    def run(self, tool: str, payload: dict = None, suite: str = None):
        body = {"tool": tool, **(payload or {})}
        if suite:
            body["suite"] = suite
        return self._request("POST", "/api/v1/run", body)

    def artifact(self, tool: str, payload: dict = None):
        return self._request("POST", f"/api/v1/artifacts/{urllib.parse.quote(tool)}", payload or {})

    def doc(self, tool: str, input_data: dict = None, options: dict = None):
        return self._request("POST", f"/api/v1/docs/{urllib.parse.quote(tool)}", {"input": input_data or {}, "options": options or {}})

    def compute(self, tool: str, payload: dict = None):
        return self._request("POST", f"/api/v1/compute/{urllib.parse.quote(tool)}", payload or {})

    def tool(self, tool_name: str, payload: dict = None):
        return self._request("POST", f"/api/v1/tools/{urllib.parse.quote(tool_name)}", payload or {})

    @staticmethod
    def save_artifact(response: dict, output_path: str):
        raw = base64.b64decode(response["data"])
        with open(output_path, "wb") as f:
            f.write(raw)
        return len(raw)
