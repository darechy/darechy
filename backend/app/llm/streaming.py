"""Request-local bridge from synchronous Ollama inference to HTTP streaming."""

from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass
from threading import Event


class GenerationStopped(Exception):
    """The HTTP client stopped reading the answer."""


@dataclass
class StreamRun:
    cancelled: Event
    emit: Callable[[str], None]

    def check(self) -> None:
        if self.cancelled.is_set():
            raise GenerationStopped


current_stream: ContextVar[StreamRun | None] = ContextVar("current_stream", default=None)
