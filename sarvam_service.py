import os
import re
from pathlib import Path
from typing import Dict, List, Optional

import requests
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

SARVAM_BASE_URL = "https://api.sarvam.ai"
DEFAULT_STT_MODEL = "saaras:v4"
DEFAULT_TTS_MODEL = "bulbul:v3"
DEFAULT_TTS_SPEAKER = "priya"
DEFAULT_TRANSLATE_MODEL = "mayura:v1"

TELUGU_UNICODE_RE = re.compile(r"[\u0C00-\u0C7F]")


def get_sarvam_api_key() -> str:
    """Return the configured Sarvam AI API key from environment."""
    load_dotenv(BASE_DIR / ".env", override=False)
    api_key = (os.getenv("SARVAM_API_KEY") or "").strip()
    if not api_key:
        raise RuntimeError(
            "SARVAM_API_KEY is missing in .env. Add it and restart the backend."
        )
    return api_key


def _sarvam_headers(json_body: bool = False) -> Dict[str, str]:
    headers = {"api-subscription-key": get_sarvam_api_key()}
    if json_body:
        headers["Content-Type"] = "application/json"
    return headers


def contains_telugu(text: str) -> bool:
    """Return True if text contains Telugu Unicode characters."""
    return bool(TELUGU_UNICODE_RE.search(text or ""))


def normalize_language(language: Optional[str] = None, language_code: Optional[str] = None) -> tuple[str, str]:
    """Normalize language name and BCP-47 code to English (en-IN) or Telugu (te-IN)."""
    lang_val = (language or "").strip().lower()
    code_val = (language_code or "").strip().lower()

    if lang_val.startswith("te") or code_val.startswith("te"):
        return "Telugu", "te-IN"
    return "English", "en-IN"


def clean_text_for_speech(text: str) -> str:
    """Strip markdown markers so TTS output sounds natural."""
    cleaned = re.sub(r"```[\s\S]*?```", " ", str(text or ""))
    cleaned = re.sub(r"[*_`#>]+", " ", cleaned)
    cleaned = re.sub(r"^\s*[-•]\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.strip()


def split_text_chunks(text: str, max_length: int = 900) -> List[str]:
    """Split text into chunks at sentence/line boundaries without exceeding max_length."""
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= max_length:
        return [text]

    parts = re.findall(r"[^.!?\n।]+[.!?\n।]*", text) or [text]
    chunks: List[str] = []
    current = ""

    for raw_part in parts:
        part = raw_part.strip()
        if not part:
            continue

        if len(part) > max_length:
            if current:
                chunks.append(current)
                current = ""
            words = part.split()
            for word in words:
                if not current:
                    current = word
                elif len(current) + 1 + len(word) <= max_length:
                    current += " " + word
                else:
                    chunks.append(current)
                    current = word
        elif not current:
            current = part
        elif len(current) + 1 + len(part) <= max_length:
            current += " " + part
        else:
            chunks.append(current)
            current = part

    if current:
        chunks.append(current)
    return chunks


def _extract_error_message(response: requests.Response) -> str:
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if payload.get("detail"):
                return str(payload["detail"])
            if payload.get("message"):
                return str(payload["message"])
    except Exception:
        pass
    return response.text[:300] or f"HTTP {response.status_code}"


def sarvam_transcribe(
    audio_bytes: bytes,
    filename: str = "audio.webm",
    content_type: str = "audio/webm",
    language_code: Optional[str] = None,
    mode: str = "transcribe",
) -> Dict[str, str]:
    """Transcribe speech audio (English/Telugu) using Sarvam AI Speech-to-Text."""
    if not audio_bytes:
        raise ValueError("Audio file is empty.")

    # Normalize MIME type (strip codec parameters like ";codecs=opus")
    clean_content_type = (content_type or "audio/webm").split(";")[0].strip()

    data = {
        "model": DEFAULT_STT_MODEL,
        "mode": mode,
    }
    if language_code and language_code.strip().lower() not in ("", "auto", "unknown"):
        data["language_code"] = language_code.strip()

    files = {
        "file": (filename or "audio.webm", audio_bytes, clean_content_type),
    }

    response = requests.post(
        f"{SARVAM_BASE_URL}/speech-to-text",
        headers=_sarvam_headers(json_body=False),
        data=data,
        files=files,
        timeout=60,
    )

    if not response.ok:
        raise RuntimeError(
            f"Sarvam STT error ({response.status_code}): {_extract_error_message(response)}"
        )

    payload = response.json()
    transcript = (payload.get("transcript") or "").strip()
    detected_code = (payload.get("language_code") or language_code or "en-IN").strip()

    return {
        "transcript": transcript,
        "language_code": detected_code,
    }


def sarvam_tts(
    text: str,
    language_code: str = "en-IN",
    speaker: Optional[str] = None,
    pace: float = 1.0,
) -> Dict[str, object]:
    """Convert English or Telugu text to speech WAV chunks using Sarvam AI Bulbul."""
    cleaned = clean_text_for_speech(text)
    if not cleaned:
        raise ValueError("No text provided for speech synthesis.")

    # Pick Telugu voice automatically if text itself contains Telugu script
    target_code = "te-IN" if (
        (language_code or "").lower().startswith("te") or contains_telugu(cleaned)
    ) else "en-IN"

    chunks = split_text_chunks(cleaned, max_length=900)
    audios: List[str] = []

    for chunk in chunks:
        body = {
            "text": chunk,
            "target_language_code": target_code,
            "language_code": target_code,
            "model": DEFAULT_TTS_MODEL,
            "speaker": speaker or DEFAULT_TTS_SPEAKER,
            "pace": pace,
        }

        response = requests.post(
            f"{SARVAM_BASE_URL}/text-to-speech",
            headers=_sarvam_headers(json_body=True),
            json=body,
            timeout=60,
        )

        if not response.ok:
            raise RuntimeError(
                f"Sarvam TTS error ({response.status_code}): {_extract_error_message(response)}"
            )

        payload = response.json()
        chunk_audios = payload.get("audios") or []
        if not chunk_audios:
            raise RuntimeError("Sarvam TTS returned no audio data.")
        audios.extend(chunk_audios)

    return {
        "audios": audios,
        "language_code": target_code,
        "mime_type": "audio/wav",
    }


def sarvam_translate(
    text: str,
    source_language_code: str = "auto",
    target_language_code: str = "te-IN",
    mode: str = "formal",
) -> str:
    """Translate text between English and Telugu using Sarvam AI Translate."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""

    if source_language_code == target_language_code:
        return cleaned

    chunks = split_text_chunks(cleaned, max_length=900)
    translated_parts: List[str] = []

    for chunk in chunks:
        body = {
            "input": chunk,
            "source_language_code": source_language_code or "auto",
            "target_language_code": target_language_code,
            "model": DEFAULT_TRANSLATE_MODEL,
            "mode": mode,
        }

        response = requests.post(
            f"{SARVAM_BASE_URL}/translate",
            headers=_sarvam_headers(json_body=True),
            json=body,
            timeout=60,
        )

        if not response.ok:
            raise RuntimeError(
                f"Sarvam Translate error ({response.status_code}): {_extract_error_message(response)}"
            )

        payload = response.json()
        translated = (payload.get("translated_text") or "").strip()
        if not translated:
            raise RuntimeError("Sarvam Translate returned an empty translation.")
        translated_parts.append(translated)

    return "\n".join(translated_parts)
