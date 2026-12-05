import os
from typing import Any

import requests
import streamlit as st


st.set_page_config(page_title="AI Cinema Studio (Streamlit Companion)", page_icon="🎬", layout="wide")


def _initial_api_base() -> str:
    secret_value = st.secrets.get("API_BASE_URL", "")
    env_value = os.getenv("STUDIO_API_BASE_URL", "")
    return str(secret_value or env_value).rstrip("/")


def _initial_password() -> str:
    secret_value = st.secrets.get("OWNER_PASSWORD", "")
    return str(secret_value)


def _ensure_session() -> requests.Session:
    if "api_session" not in st.session_state:
        st.session_state.api_session = requests.Session()
    return st.session_state.api_session


def _api_get(path: str) -> requests.Response:
    base = st.session_state.api_base.rstrip("/")
    return _ensure_session().get(f"{base}{path}", timeout=30)


def _api_post(path: str, payload: dict[str, Any]) -> requests.Response:
    base = st.session_state.api_base.rstrip("/")
    return _ensure_session().post(
        f"{base}{path}",
        json=payload,
        headers={"x-studio-request": "1"},
        timeout=30,
    )


st.title("AI Cinema Studio (Streamlit companion)")
st.caption("This UI talks to an already-running AI Cinema Studio backend API.")

if "api_base" not in st.session_state:
    st.session_state.api_base = _initial_api_base()
if "owner_password" not in st.session_state:
    st.session_state.owner_password = _initial_password()

with st.sidebar:
    st.header("Connection")
    st.text_input("API base URL", key="api_base", placeholder="https://your-api-host.onrender.com")
    st.text_input("Owner password", key="owner_password", type="password")
    login_clicked = st.button("Sign in", use_container_width=True)
    if st.button("Sign out", use_container_width=True):
        try:
            _api_post("/api/auth/logout", {})
        except Exception:
            pass
        st.session_state.pop("api_session", None)
        st.rerun()

if not st.session_state.api_base:
    st.warning("Set API base URL first (for localhost: http://127.0.0.1:4680).")
    st.stop()

if login_clicked:
    if not st.session_state.owner_password:
        st.error("Enter the owner password.")
    else:
        try:
            res = _api_post("/api/auth/login", {"password": st.session_state.owner_password})
            if res.ok:
                st.success("Signed in.")
            else:
                message = res.json().get("message", "Login failed")
                st.error(str(message))
        except Exception as exc:
            st.error(f"Login request failed: {exc}")

try:
    auth = _api_get("/api/auth/session")
    if not auth.ok:
        st.error(f"Auth probe failed ({auth.status_code}).")
        st.stop()
    auth_payload = auth.json()
except Exception as exc:
    st.error(f"Cannot reach API: {exc}")
    st.stop()

if not auth_payload.get("authenticated", False):
    st.info("Please sign in from the sidebar.")
    st.stop()

col1, col2 = st.columns(2)
with col1:
    try:
        status = _api_get("/api/status")
        if status.ok:
            st.subheader("Studio status")
            st.json(status.json())
        else:
            st.error(f"/api/status failed ({status.status_code})")
    except Exception as exc:
        st.error(f"Status request failed: {exc}")

with col2:
    try:
        projects = _api_get("/api/projects")
        if projects.ok:
            data = projects.json()
            st.subheader(f"Projects ({len(data)})")
            st.dataframe(data, use_container_width=True)
        else:
            st.error(f"/api/projects failed ({projects.status_code})")
    except Exception as exc:
        st.error(f"Projects request failed: {exc}")

