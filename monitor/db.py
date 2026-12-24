"""Small Supabase REST client (no SDK needed)."""
import requests


class DatabaseError(Exception):
    pass


class Database:
    def __init__(self, url: str, key: str):
        self.base = url.rstrip("/") + "/rest/v1"
        self.session = requests.Session()
        self.session.headers.update({"apikey": key, "Content-Type": "application/json"})
        if key.startswith("eyJ"):  # legacy service_role key (a JWT)
            self.session.headers["Authorization"] = f"Bearer {key}"

    def _request(self, method, path, **kwargs):
        try:
            response = self.session.request(method, self.base + path, timeout=30, **kwargs)
        except requests.RequestException as exc:
            raise DatabaseError(f"Database unreachable ({type(exc).__name__})") from exc
        if response.status_code >= 300:
            raise DatabaseError(f"Database error {response.status_code}: {response.text[:300]}")
        return response.json() if response.content else None

    def rpc(self, name, **args):
        return self._request("POST", f"/rpc/{name}", json=args)

    def select(self, table, **params):
        return self._request("GET", f"/{table}", params=params)

    def update(self, table, match: dict, values: dict):
        params = {column: f"eq.{value}" for column, value in match.items()}
        return self._request("PATCH", f"/{table}", params=params, json=values)

    def insert(self, table, values: dict):
        return self._request("POST", f"/{table}", json=values)
