"""Extract a bounded preview of a user attachment for local chat."""

from io import BytesIO
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PdfReadError

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_TEXT_CHARS = 6500
MAX_PDF_PAGES = 12
TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".json", ".log", ".py", ".js", ".ts", ".tsx", ".html", ".css", ".yaml", ".yml"}


def extract_attachment(name: str, data: bytes) -> tuple[str, bool]:
    suffix = Path(name).suffix.lower()
    if suffix in TEXT_EXTENSIONS:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeError as exc:
            raise ValueError("Текстовый файл должен быть в кодировке UTF-8.") from exc
        partial = len(text) > MAX_TEXT_CHARS
    elif suffix == ".pdf":
        try:
            reader = PdfReader(BytesIO(data))
            if reader.is_encrypted:
                raise ValueError("PDF защищён паролем.")
            count = len(reader.pages)
            parts = []
            chars = 0
            for index in range(min(count, MAX_PDF_PAGES)):
                page_text = (reader.pages[index].extract_text() or "").strip()
                if not page_text:
                    continue
                part = f"[Страница {index + 1}]\n{page_text}"
                parts.append(part)
                chars += len(part) + 2
                if chars > MAX_TEXT_CHARS:
                    break
            text = "\n\n".join(parts)
            partial = count > MAX_PDF_PAGES or chars > MAX_TEXT_CHARS
        except (PdfReadError, RecursionError, OSError, OverflowError) as exc:
            raise ValueError("Не удалось прочитать PDF.") from exc
    else:
        raise ValueError("Выберите PDF или текстовый файл, например TXT, MD, CSV или JSON.")
    if not text.strip() or "\x00" in text:
        raise ValueError("В файле не найден читаемый текст. PDF со сканами пока не поддерживаются.")
    return text[:MAX_TEXT_CHARS].strip(), partial
