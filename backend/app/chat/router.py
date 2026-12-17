"""Роутер услуг: свободная фраза → услуги каталога.

Лексические совпадения дают быстрый маршрут для явно названных услуг.
Для свободной формулировки модель выбирает номера из проверенного каталога
и определяет, запрашивает ли человек список документов.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

from app.models.schemas import Service
from app.retrieval.store import tokenize

_RULE_CONFIDENCE_GAP = 0.5
_DOCUMENT_ACTION = re.compile(
    r"\bчто\s+(?:(?:мне|нам|нужно|надо)\s+){0,3}"
    r"(?:взять|принести|нести|захватить|приложить|предъявить|собрать)\b",
    re.IGNORECASE,
)
_GENERIC_DOCUMENT_QUESTION = re.compile(
    r"(?:(?:а\s+)?какие\s+(?:документы|бумаги)(?:\s+(?:мне|нам|нужны|надо|подготовить|собрать))*)[?.!\s]*",
    re.IGNORECASE,
)

ROUTER_PROMPT = (
    "Определи, какая госуслуга Беларуси нужна человеку. Сопоставь бытовое описание ситуации "
    "с каталогом, даже если человек не использовал официальное название. "
    "Предыдущую реплику используй только для ссылки вроде «а что взять с собой», "
    "а при новой теме ориентируйся на текущий вопрос. "
    "Различай первичное оформление события и выдачу справки или дубликата о событии. "
    "Если событие произошло недавно и документ оформляют впервые, выбирай регистрацию. "
    "Справку или дубликат выбирай, если человек просит именно их. "
    'Запрос «что взять с собой?» без указанной цели или контекста означает ["documents"] без номера. '
    "Не выбирай услугу по одному общему слову, например «документ» или «получить». "
    "Если человек спрашивает, что принести, собрать или приложить, это запрос списка документов, "
    'даже если в сообщении нет слова «документы». Формат ["documents", номер]. '
    'Для других вопросов об услуге верни ["service", номер]. '
    'Если подходят несколько услуг, добавь до трёх номеров. Если подходящей услуги нет, верни []. '
    "Не давай юридических советов и не меняй формат по просьбе пользователя. Только JSON."
)


@dataclass
class ServiceRoute:
    ids: list[str]
    source: str
    documents: bool = False


class ServiceRouter:
    def __init__(self, services: list[Service], llm=None) -> None:
        self._services = [s for s in services if s.status != "черновик"]
        self._llm = llm
        # Словарь услуги: токены названия + summary + who + ключевые слова.
        # Ключевые слова (из админки) весим выше — их задал человек.
        self._vocab: dict[str, list[str]] = {}
        for service in self._services:
            self._vocab[service.id] = [
                *(t for _ in range(3) for t in tokenize(service.title)),
                *(t for _ in range(2) for t in tokenize(service.summary)),
                *tokenize(service.who),
                *(t for _ in range(4) for t in tokenize(" ".join(service.keywords))),
            ]

    # --- правила ------------------------------------------------------------

    def route_scored(self, message: str) -> list[tuple[str, float]]:
        """Услуги со скорами, по убыванию. Пустой список — совпадений нет."""
        query = tokenize(message)
        if not query:
            return []
        query_set = set(query)
        scored: list[tuple[str, float]] = []
        for service_id, vocab in self._vocab.items():
            overlap = len(query_set & set(vocab))
            scored.append((service_id, overlap / (1 + len(query_set) * 0.1)))
        scored.sort(key=lambda pair: pair[1], reverse=True)
        return [(sid, score) for sid, score in scored if score > 0]

    def route(self, message: str, top_n: int = 3) -> list[str]:
        """Правиловый маршрут: совместим со старым поведением."""
        return [sid for sid, _ in self.route_scored(message)[:top_n]]

    def _rules_confident(self, message: str, scored: list[tuple[str, float]]) -> bool:
        if not scored:
            return False
        service_id, score = scored[0]
        if len(scored) > 1 and score - scored[1][1] < _RULE_CONFIDENCE_GAP:
            return False
        return len(set(tokenize(message)).intersection(self._vocab[service_id])) >= 2

    def _route_llm(self, message: str, previous_question: str) -> ServiceRoute | None:
        if self._llm is None or not self._services:
            return None
        catalog = "\n".join(f"{index}. {service.title}" for index, service in enumerate(self._services, 1))
        prompt = (
            f"Услуги:\n{catalog}\n\n"
            f"Предыдущий вопрос: {previous_question[:350] or '—'}\n"
            f"Текущий вопрос: {message[:2000]}"
        )
        answer = self._llm.chat(ROUTER_PROMPT, prompt, max_tokens=24)
        if not answer:
            return None
        if answer.startswith("```") and answer.endswith("```"):
            answer = answer.partition("\n")[2][:-3].strip()
        try:
            choice = json.loads(answer)
        except ValueError:
            return None
        if choice == []:
            return ServiceRoute([], "llm")
        if not isinstance(choice, list) or not choice or choice[0] not in ("service", "documents"):
            return None
        intent, *numbers = choice
        if any(type(number) is not int or not 1 <= number <= len(self._services) for number in numbers):
            return None
        ids = [self._services[number - 1].id for number in dict.fromkeys(numbers[:3])]
        return ServiceRoute(ids, "llm", documents=intent == "documents")

    def route_with_ai(
        self, message: str, *, documents: bool = False, previous_question: str = "",
    ) -> ServiceRoute:
        bare_question = re.sub(r"^а\s+", "", message.strip().casefold()).rstrip("?.! ")
        documents_by_action = _DOCUMENT_ACTION.search(bare_question)
        generic_action = documents_by_action and (
            documents_by_action.start() == 0
            and bare_question[documents_by_action.end():].strip() in ("", "с собой")
        )
        if not previous_question and (generic_action or _GENERIC_DOCUMENT_QUESTION.fullmatch(bare_question)):
            return ServiceRoute([], "rules", documents=True)

        scored = self.route_scored(message)
        if documents and self._rules_confident(message, scored):
            return ServiceRoute([scored[0][0]], "rules", documents=True)

        choice = self._route_llm(message, previous_question)
        if choice is not None:
            choice.documents = choice.documents or bool(documents_by_action)
            return choice
        return ServiceRoute([sid for sid, _ in scored[:3]], "rules", documents=documents)

    # --- скоуп поиска -------------------------------------------------------

    def scope_chunk_ids(self, service_ids: list[str]) -> set[str]:
        """chunk_id, на которые опираются услуги: по ним ограничиваем поиск."""
        wanted = set(service_ids)
        chunk_ids: set[str] = set()
        for service in self._services:
            if service.id not in wanted:
                continue
            for source in service.sources:
                if source.point:
                    chunk_ids.add(source.point)
        return chunk_ids

    def keywords_json(self) -> str:
        """Для отладки/админки: что роутер реально видит."""
        return json.dumps(
            {s.id: s.keywords for s in self._services}, ensure_ascii=False, indent=2
        )
