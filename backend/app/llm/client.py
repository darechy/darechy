"""Клиент локальной LLM (Ollama REST) — chat + embeddings.

Все методы возвращают None при недоступности сервиса: оркестратор обязан
работать в деградированном режиме (экстрактивный ответ), а не падать.
Подменяется фейком в тестах.
"""

import json
import math

import httpx

from app.core.config import Settings
from app.llm.streaming import current_stream


class LlmClient:
    def __init__(self, settings: Settings) -> None:
        self.base_url = settings.ollama_base_url.rstrip("/")
        self.chat_model = settings.llm_model
        self.embedding_model = settings.embedding_model
        self.embedding_dim = settings.embedding_dim
        self.chat_keep_alive = settings.chat_keep_alive
        self.embed_keep_alive = settings.embed_keep_alive
        self.max_new_tokens = settings.max_new_tokens

    # --- эмбеддинги ---------------------------------------------------------

    def embed(self, text: str) -> list[float] | None:
        vectors = self.embed_batch([text])
        return vectors[0] if vectors else None

    def embed_batch(self, texts: list[str]) -> list[list[float]] | None:
        """Эмбеддинги пачкой. Порядок ответа = порядок входа (гарантия Ollama).

        Проверяем форму и числовые значения до передачи в Qdrant.
        """
        if not texts:
            return []
        try:
            resp = httpx.post(
                f"{self.base_url}/api/embed",
                json={
                    "model": self.embedding_model,
                    "input": texts,
                    "keep_alive": self.embed_keep_alive,
                },
                timeout=120.0,
            )
            resp.raise_for_status()
            payload = resp.json()
        except (httpx.HTTPError, ValueError):
            return None
        if not isinstance(payload, dict):
            return None
        embeddings = payload.get("embeddings")
        if not isinstance(embeddings, list) or len(embeddings) != len(texts):
            return None
        for vector in embeddings:
            if not isinstance(vector, list) or len(vector) != self.embedding_dim:
                return None
            if not all(type(value) in (float, int) and math.isfinite(value) for value in vector):
                return None
        return embeddings

    # --- генерация ----------------------------------------------------------

    def chat(
        self, system_prompt: str, user_prompt: str, max_tokens: int | None = None
    ) -> str | None:
        """Генерация. `max_tokens` — свой потолок длины (роутеру хватает ~20)."""
        if current_stream.get() is not None:
            return self.stream_chat(system_prompt, user_prompt, max_tokens=max_tokens)

        try:
            resp = httpx.post(
                f"{self.base_url}/api/chat",
                json={
                    "model": self.chat_model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "stream": False,
                    # Thinking-режим Qwen3 не нужен: у нас ответ строго по
                    # фрагментам, а размышления только жгут время на слабой машине.
                    "think": False,
                    "keep_alive": self.chat_keep_alive,
                    # num_predict — потолок длины ответа. Без него модель на
                    # 1.7b охотно пишет 1500 токенов (~70 с) вместо трёх
                    # предложений: замерено, ответ про пособие занимал 72 с.
                    "options": {
                        "temperature": 0.1,
                        "num_predict": max_tokens or self.max_new_tokens,
                    },
                },
                timeout=120.0,
            )
            resp.raise_for_status()
            payload = resp.json()
            if payload.get("done_reason") == "length":
                return None
            content = payload["message"]["content"]
            if isinstance(content, str) and "<think>" in content:
                if "</think>" not in content:
                    return None
                content = content.rsplit("</think>", 1)[1]
        except (httpx.HTTPError, KeyError, TypeError, ValueError):
            return None
        return content.strip() if isinstance(content, str) and content.strip() else None

    def stream_chat(
        self, system_prompt: str, user_prompt: str, max_tokens: int | None = None,
        *, on_text=None, allow_partial: bool = False,
    ) -> str | None:
        run = current_stream.get()
        answer = ""
        done = False
        try:
            if run:
                run.check()
            with httpx.stream(
                "POST", f"{self.base_url}/api/chat",
                json={
                    "model": self.chat_model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "stream": True,
                    "think": False,
                    "keep_alive": self.chat_keep_alive,
                    "options": {"temperature": 0.1, "num_predict": max_tokens or self.max_new_tokens},
                },
                timeout=120.0,
            ) as response:
                response.raise_for_status()
                inside_thinking = False
                pending = ""
                for line in response.iter_lines():
                    if run:
                        run.check()
                    if not line:
                        continue
                    event = json.loads(line)
                    if event.get("error"):
                        return None
                    token = event.get("message", {}).get("content", "")
                    if isinstance(token, str):
                        pending += token
                        while pending:
                            marker = "</think>" if inside_thinking else "<think>"
                            if marker in pending:
                                lead, pending = pending.split(marker, 1)
                                if not inside_thinking:
                                    answer += lead
                                    if on_text and lead:
                                        on_text(lead)
                                inside_thinking = not inside_thinking
                                continue
                            # Keep a split opening/closing tag for the next NDJSON event.
                            keep = next((n for n in range(len(marker) - 1, 0, -1) if pending.endswith(marker[:n])), 0)
                            text, pending = (pending[:-keep], pending[-keep:]) if keep else (pending, "")
                            if not inside_thinking and text:
                                answer += text
                                if on_text:
                                    on_text(text)
                            break
                    if event.get("done"):
                        done = True
                        if event.get("done_reason") == "length" and not allow_partial:
                            return None
                        if not inside_thinking and pending:
                            answer += pending
                            if on_text:
                                on_text(pending)
                        break
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            return None
        return (answer.strip() or None) if done else None

    # --- доступность --------------------------------------------------------

    def _installed_models(self) -> list[str] | None:
        try:
            resp = httpx.get(f"{self.base_url}/api/tags", timeout=3.0)
            resp.raise_for_status()
            payload = resp.json()
        except (httpx.HTTPError, ValueError):
            return None
        models = payload.get("models") if isinstance(payload, dict) else None
        if not isinstance(models, list):
            return None
        return [
            model["name"]
            for model in models
            if isinstance(model, dict) and isinstance(model.get("name"), str)
        ]

    def available_models(self) -> list[str]:
        return self._installed_models() or []

    def ping(self) -> bool:
        """Ollama отвечает (не значит, что модели скачаны)."""
        return self._installed_models() is not None

    def chat_ready(self) -> bool:
        """Скачана ли именно наша чат-модель — иначе будет экстрактивный режим."""
        return self.model_status()["chat_installed"]

    def model_status(self) -> dict[str, bool]:
        models = self._installed_models()

        def tagged(name: str) -> str:
            return name if ":" in name.rsplit("/", 1)[-1] else f"{name}:latest"

        installed = {tagged(name) for name in models or []}
        return {
            "ollama_reachable": models is not None,
            "chat_installed": tagged(self.chat_model) in installed,
            "embedding_installed": tagged(self.embedding_model) in installed,
        }

