"""Проверка лексической маршрутизации и ответов модели по каталогу."""

from app.chat.router import ServiceRouter
from app.models.schemas import Service
from tests.fakes import FakeLlm


def _service(sid: str, title: str, keywords=None, status="проверена", point=None) -> Service:
    return Service(
        id=sid,
        title=title,
        situation="rozhdenie-rebenka",
        summary=title,
        who="",
        amount="",
        deadline="",
        checklist=[],
        sources=[] if point is None else [{"title": "акт", "point": point}],
        keywords=keywords or [],
        status=status,
    )


SERVICES = [
    _service("posobie-rozhdenie", "Единовременное пособие при рождении ребёнка",
             ["пособие при рождении"], point="act_st-11_п-2"),
    _service("posobie-uhod", "Пособие по уходу за ребёнком до 3 лет",
             ["уход за ребенком"], point="act_st-13_п-2"),
]


class RecordingLlm(FakeLlm):
    """LLM-двойка, которая записывает промпты и отвечает по сценарию."""

    def __init__(self, answer=None, max_tokens=None):
        super().__init__()
        self.answer = answer
        self.calls = []
        self.last_max_tokens = None

    def chat(self, system_prompt, user_prompt, max_tokens=None):
        self.calls.append(user_prompt)
        self.last_max_tokens = max_tokens
        return self.answer


def test_rules_confident_do_not_call_llm() -> None:
    llm = RecordingLlm(answer='["documents", 2]')
    router = ServiceRouter(SERVICES, llm=llm)
    route = router.route_with_ai("документы: единовременное пособие при рождении ребёнка", documents=True)
    assert route.source == "rules"
    assert route.ids == ["posobie-rozhdenie"]
    assert llm.calls == [], "при уверенных правилах LLM звать нельзя"


def test_ambiguous_question_goes_to_llm() -> None:
    llm = RecordingLlm(answer='["documents", 2]')
    router = ServiceRouter(SERVICES, llm=llm)
    route = router.route_with_ai("сидим с малышом дома, на что рассчитывать")
    assert route.source == "llm"
    assert route.ids == ["posobie-uhod"]
    assert route.documents
    assert len(llm.calls) == 1


def test_router_asks_for_short_answer() -> None:
    """Роутеру хватает ~20 токенов: без лимита арбитр стоит секунды."""
    llm = RecordingLlm(answer='["documents", 2]')
    ServiceRouter(SERVICES, llm=llm).route_with_ai("сидим с малышом дома")
    assert llm.last_max_tokens == 24


def test_llm_garbage_falls_back_to_rules() -> None:
    llm = RecordingLlm(answer="не знаю, наверное что-то про детей")
    router = ServiceRouter(SERVICES, llm=llm)
    route = router.route_with_ai("сидим с малышом дома, на что рассчитывать")
    assert route.source == "rules"
    assert route.ids == []


def test_llm_unavailable_falls_back_to_rules() -> None:
    router = ServiceRouter(SERVICES, llm=RecordingLlm(answer=None))
    route = router.route_with_ai("сидим с малышом дома")
    assert route.source == "rules"
    assert route.ids == []


def test_invalid_catalog_number_is_rejected() -> None:
    router = ServiceRouter(SERVICES, llm=RecordingLlm(answer='["documents", 99]'))
    route = router.route_with_ai("сидим с малышом дома")
    assert route.source == "rules"
    assert route.ids == []


def test_json_in_markdown_block_is_parsed() -> None:
    fence = chr(96) * 3
    llm = RecordingLlm(answer=f'{fence}json\n["service", 2]\n{fence}')
    route = ServiceRouter(SERVICES, llm=llm).route_with_ai("сидим с малышом дома")
    assert route.ids == ["posobie-uhod"]


def test_drafts_are_invisible_to_router() -> None:
    services = [*SERVICES, _service("chernovik", "Черновик услуги", status="черновик")]
    llm = RecordingLlm(answer='["service", 3]')
    route = ServiceRouter(services, llm=llm).route_with_ai("что оформить")
    assert route.ids == []
    assert "Черновик услуги" not in llm.calls[0]


def test_empty_model_choice_rejects_a_weak_lexical_match() -> None:
    llm = RecordingLlm(answer="[]")
    router = ServiceRouter(SERVICES, llm=llm)
    question = "можно скачать фильм с названием Единовременное?"
    assert router.route(question) == ["posobie-rozhdenie"]
    route = router.route_with_ai(question)
    assert route.source == "llm"
    assert route.ids == []


def test_bare_document_question_has_no_service_without_context() -> None:
    llm = RecordingLlm(answer='["documents", 1]')
    router = ServiceRouter(SERVICES, llm=llm)
    for question in ("что взять с собой?", "а какие документы нужны?"):
        route = router.route_with_ai(question)
        assert not route.ids
        assert route.documents
    assert llm.calls == []

    route = router.route_with_ai("что взять с собой?", previous_question="пособие при рождении")
    assert route.ids == ["posobie-rozhdenie"]
    assert route.documents
    assert "Предыдущий вопрос: пособие при рождении" in llm.calls[0]


def test_scope_chunk_ids_from_service_sources() -> None:
    router = ServiceRouter(SERVICES, llm=RecordingLlm(answer="[]"))
    assert router.scope_chunk_ids(["posobie-rozhdenie"]) == {"act_st-11_п-2"}
    assert router.scope_chunk_ids([]) == set()
    assert router.scope_chunk_ids(["нет-такой"]) == set()


def test_route_without_llm_behaves_like_rules() -> None:
    router = ServiceRouter(SERVICES)
    route = router.route_with_ai("документы: единовременное пособие при рождении ребёнка", documents=True)
    assert route.source == "rules"
    assert route.ids == ["posobie-rozhdenie"]
