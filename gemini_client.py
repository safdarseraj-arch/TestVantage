"""One Gemini client setup shared by every backend caller."""

from __future__ import annotations

import httpx
from google import genai
from google.genai import types


def gemini_http_options(timeout_ms: int | None = None) -> types.HttpOptions:
    # Windows networks with broken IPv6 hang on each of Google's IPv6 addresses before
    # trying IPv4 (Hybrid AI fill stuck for minutes); binding to 0.0.0.0 forces IPv4.
    return types.HttpOptions(
        timeout=timeout_ms,
        client_args={"transport": httpx.HTTPTransport(local_address="0.0.0.0")},
        async_client_args={"transport": httpx.AsyncHTTPTransport(local_address="0.0.0.0")},
    )


def make_gemini_client(api_key: str | None = None, timeout_ms: int | None = None) -> genai.Client:
    options = gemini_http_options(timeout_ms)
    if api_key:
        return genai.Client(api_key=api_key, http_options=options)
    return genai.Client(http_options=options)
