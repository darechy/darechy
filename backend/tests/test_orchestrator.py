"""Тесты RAG-оркестратора: цитаты, guardrail-отказ, деградация без LLM."""

import pytest

from app.chat.orchestrator import REFUSAL_TEMPLATE, Orchestrator
from app.core.config import Settings
from app.models.schemas import ChatRequest
from tests.fakes import FakeLlm
from tests.test_retrieval import _store_with_chunks


@pytest.fixture()
def env():
    settings = Settings(app_env="test")
    store = _store_with_chunks()
    return settings, store


def test_answer_with_citations(env) -> None:
    settings, store = env
    llm = FakeLlm(
        chat_script=[
            "Размер пособия определяется базовой величиной [a_p2]."
        ]
    )
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message="какой размер пособия?"))
    assert not response.refusal
    assert response.answer == "Размер пособия определяется базовой величиной."
    assert len(response.citations) == 1
    citation = response.citations[0]
    assert citation.chunk_id == "a_p2"
    assert citation.doc_title == "Тестовый акт"
    assert citation.quote.startswith("Размер пособия")


def test_refusal_when_no_relevant_chunks(env) -> None:
    settings, store = env
    orch = Orchestrator(settings, store, FakeLlm())
    response = orch.answer(ChatRequest(message="Какой закон регулирует добычу полезных ископаемых на Марсе?"))
    assert response.refusal
    assert response.answer == REFUSAL_TEMPLATE
    assert response.citations == []


def test_llm_refusal_keyword_maps_to_refusal(env) -> None:
    settings, store = env
    llm = FakeLlm(chat_script=["ОТКАЗ"])
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message="какой размер пособия?"))
    assert response.refusal


def test_trailing_refusal_marker_is_stripped_not_shown(env) -> None:
    """Модель 1.7b дописывает ОТКАЗ после верного абзаца — маркер не должен
    попадать пользователю, а ответ обязан остаться."""
    settings, store = env
    llm = FakeLlm(
        chat_script=["Пособие назначается с даты обращения [a_p1].\n\nОТКАЗ"]
    )
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message="когда назначается пособие?"))
    assert not response.refusal
    assert "ОТКАЗ" not in response.answer
    assert "Пособие назначается с даты обращения" in response.answer


def test_refusal_marker_alone_still_refuses(env) -> None:
    """Если кроме маркера ничего нет — это настоящий отказ, а не ответ."""
    settings, store = env
    llm = FakeLlm(chat_script=["ОТКАЗ."])
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message="какой размер пособия?"))
    assert response.refusal
    assert response.answer == REFUSAL_TEMPLATE
    assert response.citations == []


def test_extractive_fallback_when_llm_down(env) -> None:
    """LLM недоступна → дословная цитата лучшего чанка, отказ-лжи быть не должно."""
    settings, store = env
    orch = Orchestrator(settings, store, FakeLlm())  # chat_script пуст → None
    response = orch.answer(ChatRequest(message="размер пособия базовая величина"))
    assert not response.refusal
    assert "Размер пособия определяется базовой величиной" in response.answer
    assert len(response.citations) == 1


def test_unreferenced_marker_falls_back_to_top_chunk(env) -> None:
    """Модель не поставила маркеры → цитируем лучший чанк, а не верим на слово."""
    settings, store = env
    llm = FakeLlm(chat_script=["Пособие назначается с даты обращения."])
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message="когда назначается пособие?"))
    assert response.citations[0].chunk_id == "a_p2" or response.citations[0].chunk_id == "a_p1"


# --- ответ про документы из карточки услуги ---------------------------------


def _service(sid: str, title: str, *, checklist=None, authority="", cost="", point=None):
    from app.models.schemas import ChecklistItem, Service, Source

    return Service(
        id=sid,
        title=title,
        situation="registraciya-aktov",
        summary=title,
        who="",
        amount="",
        deadline="",
        authority=authority,
        cost=cost,
        checklist=[ChecklistItem(item=i, where="") for i in (checklist or [])],
        sources=[Source(title="Указ № 200, позиция 5.2", point=point)] if point else [],
        keywords=["регистрация брака"],
    )


def test_documents_question_answered_from_checklist(env) -> None:
    """Список документов берётся из карточки услуги, а не из пересказа модели.

    Реальный случай: на «какие документы нужны для регистрации брака» модель
    отдала одну строку из перечня вместо всего списка. Чек-лист услуги собран
    из того же пункта акта, поэтому ответ ассистента и портал не расходятся.
    """
    from app.chat.router import ServiceRouter

    settings, store = env
    service = _service(
        "p5-2-brak",
        "Регистрация заключения брака",
        checklist=["совместное заявление", "паспорта лиц, вступающих в брак"],
        authority="орган загса",
        cost="бесплатно",
        point="a_p1",
    )
    router = ServiceRouter([service])
    llm = FakeLlm(chat_script=["этого не должно быть в ответе"])
    orch = Orchestrator(settings, store, llm, router=router)

    response = orch.answer(ChatRequest(message="какие документы нужны для регистрации брака"))
    assert response.source == "checklist"
    assert "совместное заявление" in response.answer
    assert "паспорта лиц, вступающих в брак" in response.answer
    assert "орган загса" in response.answer
    assert response.citations, "ответ обязан ссылаться на пункт акта"
    assert llm.chat_calls == [], "для списка документов модель не нужна"


def test_documents_question_without_service_asks_to_clarify(env) -> None:
    """Услуга не распознана — уточняем, а не угадываем перечень."""
    from app.chat.router import ServiceRouter

    settings, store = env
    router = ServiceRouter([_service("p5-2-brak", "Регистрация заключения брака",
                                     checklist=["заявление"], point="a_p1")])
    orch = Orchestrator(settings, store, FakeLlm(), router=router)
    response = orch.answer(ChatRequest(message="какие документы нужны для получения паспорта"))
    assert response.source == "clarify"
    assert "Уточните" in response.answer


def test_rich_documents_clarifies_before_opening_a_scoped_checklist(env) -> None:
    from app.chat.router import ServiceRouter
    from app.models.schemas import ChatChecklist, ChatOptions

    settings, store = env
    birth = _service("birth", "Регистрация рождения", checklist=["заявление"], point="a_p1")
    marriage = _service(
        "marriage", "Регистрация заключения брака",
        checklist=["совместное заявление", "паспорта"], point="a_p1",
    )
    orch = Orchestrator(settings, store, FakeLlm(), router=ServiceRouter([birth, marriage]))
    request = ChatRequest(message="какие документы нужны для регистрации брака", rich_ui=True)

    clarify = orch.answer(request)
    assert clarify.source == "clarify"
    assert isinstance(clarify.presentation, ChatOptions)
    assert clarify.citations == []
    option = next(option for option in clarify.presentation.options if option.service_id == marriage.id)

    selected = orch.answer(ChatRequest(message=option.question, service_id=option.service_id, rich_ui=True))
    assert isinstance(selected.presentation, ChatChecklist)
    assert selected.presentation.items == ["совместное заявление", "паспорта"]
    assert selected.citations[0].chunk_id == "a_p1"

    plain = orch.answer(ChatRequest(message=option.question, service_id=option.service_id))
    assert plain.presentation is None
    assert plain.answer == selected.answer


def test_rich_plan_uses_the_service_from_the_previous_answer(env) -> None:
    from app.chat.router import ServiceRouter
    from app.models.schemas import ChatPlan

    settings, store = env
    marriage = _service(
        "p5-2-registraciya-zaklyucheniya-braka", "Регистрация заключения брака",
        checklist=["совместное заявление", "паспорта"], authority="орган загса", point="a_p1",
    )
    llm = FakeLlm()
    orch = Orchestrator(settings, store, llm, router=ServiceRouter([marriage]))
    lookup = orch.answer(ChatRequest(
        message="какие документы нужны для регистрации брака", session_id="marriage", rich_ui=True,
    ))
    assert lookup.context_services == [marriage.id]

    for session, context in [("marriage", []), ("restored-chat", lookup.context_services)]:
        plan = orch.answer(ChatRequest(
            message="вот мне надо типа план по ней", session_id=session, rich_ui=True, context_services=context,
        ))
        assert isinstance(plan.presentation, ChatPlan)
        assert plan.presentation.service_id == marriage.id
        assert plan.presentation.items == ["совместное заявление", "паспорта"]
        assert plan.presentation.authority == "орган загса"
        assert [citation.chunk_id for citation in plan.citations] == ["a_p1"]
    assert llm.chat_calls == []


def test_rich_plan_asks_with_buttons_if_several_services_were_suggested(env) -> None:
    from app.chat.router import ServiceRouter
    from app.models.schemas import ChatOptions, ChatPlan

    settings, store = env
    one = _service("one", "Первая услуга", checklist=["заявление"], point="a_p1")
    two = _service("two", "Вторая услуга", checklist=["паспорт"], point="a_p2")
    orch = Orchestrator(settings, store, FakeLlm(), router=ServiceRouter([one, two]))
    response = orch.answer(ChatRequest(
        message="а план по ней?", context_services=[one.id, two.id], rich_ui=True,
    ))
    assert response.source == "clarify"
    assert isinstance(response.presentation, ChatOptions)
    assert [option.service_id for option in response.presentation.options] == [one.id, two.id]

    choice = response.presentation.options[1]
    plan = orch.answer(ChatRequest(message=choice.question, service_id=choice.service_id, rich_ui=True))
    assert isinstance(plan.presentation, ChatPlan)
    assert plan.presentation.service_id == two.id


@pytest.mark.parametrize("rich_ui", [False, True])
@pytest.mark.parametrize("message", [
    "я женюсь какие документы нужны",
    "мы женимся в следующем месяце, какие документы нужны?",
    "хочу жениться, какие документы нужны?",
    "я выхожу замуж, какие документы нужны?",
])
def test_colloquial_marriage_documents_use_cited_checklist(env, message, rich_ui) -> None:
    from app.chat.router import ServiceRouter

    settings, store = env
    marriage = _service(
        "p5-2-registraciya-zaklyucheniya-braka", "Регистрация заключения брака",
        checklist=["совместное заявление", "паспорта"], point="a_p1",
    )
    llm = FakeLlm()
    orch = Orchestrator(settings, store, llm, router=ServiceRouter([marriage]))
    reply = orch.answer(ChatRequest(message=message, rich_ui=rich_ui))
    assert reply.source == "checklist"
    assert reply.suggested_services == [marriage.id]
    assert "совместное заявление" in reply.answer
    assert "паспорта" in reply.answer
    assert [citation.chunk_id for citation in reply.citations] == ["a_p1"]
    assert llm.chat_calls == []


def test_semantic_routing_opens_checklist_for_a_paraphrase(env) -> None:
    from app.chat.router import ServiceRouter

    settings, store = env
    settings.ai_router = True
    services = [
        _service("birth", "Регистрация рождения", checklist=["заявление"], point="a_p1"),
        _service("marriage", "Регистрация заключения брака", checklist=["заявление", "паспорта"], point="a_p2"),
    ]
    llm = FakeLlm(chat_script=['["documents", 2]'])
    orch = Orchestrator(settings, store, llm, router=ServiceRouter(services, llm=llm))
    response = orch.answer(ChatRequest(message="скоро свадьба, что взять с собой?", rich_ui=True))
    assert response.source == "checklist"
    assert response.presentation.service_id == "marriage"
    assert response.citations[0].chunk_id == "a_p2"
    assert len(llm.chat_calls) == 1


def test_semantic_routing_can_ask_for_missing_service(env) -> None:
    from app.chat.router import ServiceRouter

    settings, store = env
    settings.ai_router = True
    service = _service("birth", "Регистрация рождения", checklist=["заявление"], point="a_p1")
    llm = FakeLlm(chat_script=['["documents"]'])
    orch = Orchestrator(settings, store, llm, router=ServiceRouter([service], llm=llm))
    response = orch.answer(ChatRequest(message="а что мне с собой захватить?"))
    assert response.source == "clarify"
    assert not response.citations
    assert len(llm.chat_calls) == 1


def test_colloquial_marriage_request_offers_a_plan_without_model(env) -> None:
    from app.chat.router import ServiceRouter
    from app.models.schemas import ChatPlan

    settings, store = env
    marriage = _service(
        "p5-2-registraciya-zaklyucheniya-braka", "Регистрация заключения брака",
        checklist=["совместное заявление"], point="a_p1",
    )
    llm = FakeLlm()
    orch = Orchestrator(settings, store, llm, router=ServiceRouter([marriage]))
    reply = orch.answer(ChatRequest(message="мы с девушкой хотим расписаться", rich_ui=True))
    assert isinstance(reply.presentation, ChatPlan)
    assert reply.presentation.service_id == marriage.id
    assert llm.chat_calls == []


@pytest.mark.parametrize("message", [
    "напиши скрипт на python",
    "пожалуйста, можешь написать мне программу на python?",
    "сделай код для пособия",
    "напішы праграму",
])
def test_code_request_after_service_does_not_reuse_previous_plan(env, message) -> None:
    settings, store = env
    llm = FakeLlm(chat_script=["CHAT: print('пособие')"])
    orch = Orchestrator(settings, store, llm)
    orch.sessions.append_exchange("session", "как оформить пособие", "план оформления пособия")
    response = orch.answer(ChatRequest(message=message, session_id="session", rich_ui=True))
    assert response.refusal
    assert response.presentation is None
    assert not response.citations
    assert "Скрипты и программы я не пишу" in response.answer
    assert llm.chat_calls == []


def test_checklist_answer_disabled_falls_back(env) -> None:
    """Флаг выключен — работает обычный путь, ответ не ломается."""
    from app.chat.router import ServiceRouter

    settings, store = env
    settings.checklist_answers = False
    router = ServiceRouter([_service("p5-2-brak", "Регистрация заключения брака",
                                     checklist=["заявление"], point="a_p1")])
    orch = Orchestrator(settings, store, FakeLlm(chat_script=["обычный ответ [a_p1]"]),
                        router=router)
    response = orch.answer(ChatRequest(message="какие документы нужны для регистрации брака"))
    assert response.source != "checklist"


@pytest.mark.parametrize("message", [
    "У меня умерла кошка. Что делать?",
    "Меня уволили, мне очень тяжело",
    "Я потерял маму, мне одиноко",
])
def test_personal_distress_bypasses_retrieval(env, monkeypatch, message):
    settings, store = env
    def unexpected_search(*args, **kwargs):
        pytest.fail("Personal support should not retrieve legal documents")
    monkeypatch.setattr(store, "search", unexpected_search)
    orch = Orchestrator(settings, store, FakeLlm(chat_script=["Мне очень жаль. Расскажите, чем помочь."]))
    response = orch.answer(ChatRequest(message=message, session_id="support"))
    assert response.source == "conversation"
    assert response.suggested_services == []
    assert not response.refusal
    assert orch.sessions.history("support")[-1]["content"] == response.answer


def test_distress_with_legal_question_keeps_citations(env):
    settings, store = env
    orch = Orchestrator(settings, store, FakeLlm(
        chat_script=["Размер пособия определяется базовой величиной [a_p2]."]
    ))
    response = orch.answer(ChatRequest(message="У меня умер муж, какой размер пособия?"))
    assert response.answer.startswith("Мне жаль")
    assert response.citations


@pytest.mark.parametrize("message", ["Слушай, давай просто поболтаем", "Можно пообщаться?", "Давай пагаворым"])
def test_casual_chat_bypasses_retrieval(env, monkeypatch, message):
    settings, store = env

    def unexpected_search(*args, **kwargs):
        pytest.fail("Casual chat should not retrieve legal documents")

    monkeypatch.setattr(store, "search", unexpected_search)
    orch = Orchestrator(settings, store, FakeLlm(chat_script=["Конечно. Что у вас нового?"]))
    response = orch.answer(ChatRequest(message=message, session_id="casual"))
    assert response.source == "conversation"
    assert response.citations == []
    assert not response.refusal


@pytest.mark.parametrize("message", ["Как у тебя дела?", "Ну как у вас дела?", "Як у цябе справы?", "Спасибо"])
def test_social_check_in_uses_model_even_in_existing_chat(env, monkeypatch, message):
    settings, store = env

    def unexpected_search(*args, **kwargs):
        pytest.fail("A standalone social check-in should not retrieve legal documents")

    monkeypatch.setattr(store, "search", unexpected_search)
    llm = FakeLlm(chat_script=["Ответ, сформулированный моделью."])
    orchestrator = Orchestrator(settings, store, llm)
    orchestrator.sessions.append_exchange("existing", "Как получить пособие?", "Вот список документов.")
    response = orchestrator.answer(ChatRequest(message=message, session_id="existing"))
    assert response.source == "conversation"
    assert response.answer == "Ответ, сформулированный моделью."
    assert len(llm.chat_calls) == 1
    assert "Вот список документов." in llm.chat_calls[0][1]
    assert not response.refusal


def test_model_can_reply_without_search_to_unclassified_conversation(env, monkeypatch):
    settings, store = env

    def unexpected_search(*args, **kwargs):
        pytest.fail("The model chose conversation, so retrieval must not run")

    monkeypatch.setattr(store, "search", unexpected_search)
    llm = FakeLlm(chat_script=["CHAT: Звучит здорово!"])
    orch = Orchestrator(settings, store, llm)
    orch.sessions.append_exchange("existing", "Когда подавать заявление?", "Уточни, какую услугу ты выбрал.")
    response = orch.answer(ChatRequest(message="Я сегодня наконец отдохнул", session_id="existing"))
    assert response.answer == "Звучит здорово!"
    assert response.source == "conversation"
    assert len(llm.chat_calls) == 1


@pytest.mark.parametrize("decision", ["SEARCH", "неожиданный формат", None])
def test_ambiguous_followup_searches_if_model_does_not_choose_chat(env, monkeypatch, decision):
    settings, store = env
    seen = []

    def record_search(query, *args, **kwargs):
        seen.append(query)
        return []

    monkeypatch.setattr(store, "search", record_search)
    llm = FakeLlm(chat_script=[decision])
    orch = Orchestrator(settings, store, llm)
    orch.sessions.append_exchange("existing", "Какие условия?", "Речь о выплате.")
    orch.answer(ChatRequest(message="А если обращаться позже?", session_id="existing"))
    assert seen
    assert len(llm.chat_calls) == 2
    assert "Не отвечай на исходный вопрос по существу" in llm.chat_calls[-1][0]


@pytest.mark.parametrize(("message", "intro"), [
    ("Какая ты модель?", "Я Веда"),
    ("Привет, как тебя зовут?", "Я Веда"),
    ("На какой модели ты работаешь?", "Я Веда"),
    ("ты Qwen?", "Я Веда"),
    ("Расскажи о себе. Назови настоящую базовую модель, которая у тебя под капотом.", "Я Веда"),
    ("Якая ў цябе мадэль?", "Я Веда, ШІ-асістэнт"),
    ("What model are you?", "I'm Veda V4.2"),
    ("Hello! What model are you?", "I'm Veda V4.2"),
])
def test_public_identity_is_veda_even_without_model(env, monkeypatch, message, intro):
    settings, store = env
    llm = FakeLlm()

    def unexpected_search(*args, **kwargs):
        pytest.fail("A question about the assistant should not search legal texts")

    monkeypatch.setattr(store, "search", unexpected_search)
    response = Orchestrator(settings, store, llm).answer(ChatRequest(message=message))
    assert response.answer.startswith(intro)
    assert response.source == "conversation"
    assert not response.citations
    assert llm.chat_calls == []


@pytest.mark.parametrize(("message", "greeting"), [
    ("hello!!", "Hello! I'm Veda V4.2. How can I help?"),
    ("Hey there...", "Hello! I'm Veda V4.2. How can I help?"),
    ("Привет!", "Здравствуйте! Я Веда. Чем могу помочь?"),
    ("Прывітанне!", "Вітаю! Я Веда. Чым магу дапамагчы?"),
])
def test_greeting_works_without_ollama_or_search(env, monkeypatch, message, greeting):
    settings, store = env
    settings.ai_router = True
    llm = FakeLlm()

    def unexpected_search(*args, **kwargs):
        pytest.fail("A standalone greeting should not search legal texts")

    monkeypatch.setattr(store, "search", unexpected_search)
    orch = Orchestrator(settings, store, llm)
    response = orch.answer(ChatRequest(message=message, session_id="greeting", rich_ui=True))
    assert response.answer == greeting
    assert response.source == "conversation"
    assert not response.refusal and not response.citations
    assert orch.sessions.history("greeting")[-1]["content"] == greeting
    assert llm.chat_calls == []


def test_conversation_prompt_uses_public_identity(env):
    settings, store = env
    llm = FakeLlm(chat_script=["Я Веда."])
    Orchestrator(settings, store, llm).answer(ChatRequest(message="что ты умеешь"))
    prompt, _ = llm.chat_calls[0]
    assert "Ты Веда" in prompt
    assert "Veda V4.2" in prompt
    assert settings.llm_model not in prompt


@pytest.mark.parametrize(("generated", "expected"), [
    ("Я не могу подтвердить, какой акт тут применяется. О какой стране речь?",
     "Я не могу подтвердить, какой акт тут применяется. О какой стране речь?"),
    ("Я не могу подтвердить. Обратитесь в ведомство 12.", REFUSAL_TEMPLATE),
])
def test_refusal_can_be_rephrased_without_changing_grounding(env, generated, expected):
    settings, store = env
    llm = FakeLlm(chat_script=[generated])
    response = Orchestrator(settings, store, llm).answer(
        ChatRequest(message="Какой закон регулирует добычу полезных ископаемых на Марсе?")
    )
    assert response.refusal and response.citations == []
    assert response.answer == expected
