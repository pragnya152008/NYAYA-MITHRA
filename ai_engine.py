
import os
import time
import random
from pathlib import Path

import requests
from dotenv import load_dotenv
from google import genai
from google.genai import types
import chromadb

from typing import Optional
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from sarvam_service import (
    contains_telugu,
    normalize_language,
    sarvam_transcribe,
    sarvam_translate,
    sarvam_tts,
)


# ==========================================
# 1. LOAD API KEY
# ==========================================

BASE_DIR = Path(__file__).resolve().parent

load_dotenv(BASE_DIR / ".env")

api_key = os.getenv("GEMINI_API_KEY")

if not api_key:
    raise ValueError("GEMINI_API_KEY missing in .env file")


# ==========================================
# 2. CONNECT TO GEMINI
# ==========================================

client = genai.Client(api_key=api_key)

GENERATION_MODEL = "gemini-3.8-flash"
EMBEDDING_MODEL = "gemini-embedding-001"


# ==========================================
# 3. CONNECT TO CHROMADB
# ==========================================

db = chromadb.PersistentClient(
    path=str(BASE_DIR / "chroma_db")
)

collection = db.get_or_create_collection(
    name="nyayamitra_legal_docs"
)


# ==========================================
# 4. RETRY HELPER
# ==========================================

def is_temporary_error(error):

    error_text = str(error).upper()

    temporary_codes = [
        "503",
        "UNAVAILABLE",
        "429",
        "RESOURCE_EXHAUSTED",
        "500",
        "502",
        "504",
        "INTERNAL"
    ]

    return any(
        code in error_text
        for code in temporary_codes
    )


def retry_request(function, operation_name, attempts=3):

    for attempt in range(attempts):

        try:
            print(
                f"[{operation_name}] Attempt {attempt + 1}/{attempts}",
                flush=True
            )

            return function()

        except Exception as error:

            if not is_temporary_error(error):
                print(
                    f"[{operation_name}] ERROR: {error}",
                    flush=True
                )
                raise

            if attempt == attempts - 1:
                raise

            delay = (2 ** attempt) + random.uniform(0, 1)

            print(
                f"[{operation_name}] Retrying in {delay:.1f} seconds...",
                flush=True
            )

            time.sleep(delay)


# ==========================================
# 5. CREATE QUESTION EMBEDDING
# ==========================================

def create_query_embedding(question):

    print("[Embedding] Creating embedding...", flush=True)

    response = retry_request(
        lambda: client.models.embed_content(
            model=EMBEDDING_MODEL,
            contents=question,
            config=types.EmbedContentConfig(
                task_type="RETRIEVAL_QUERY",
                output_dimensionality=768
            )
        ),
        "EMBEDDING"
    )

    if not response.embeddings:
        raise ValueError("No embedding returned by Gemini.")

    return response.embeddings[0].values


# ==========================================
# 6. SEARCH LEGAL DATABASE
# ==========================================

def search_legal_database(question, number_of_results=5):

    print("[Database] Checking database...", flush=True)

    total_documents = collection.count()

    print(
        f"[Database] Total passages: {total_documents}",
        flush=True
    )

    if total_documents == 0:
        return []

    query_embedding = create_query_embedding(question)

    results = collection.query(
        query_embeddings=[query_embedding],
        n_results=min(number_of_results, total_documents),
        include=[
            "documents",
            "metadatas",
            "distances"
        ]
    )

    documents = results.get("documents", [[]])[0]
    metadatas = results.get("metadatas", [[]])[0]
    distances = results.get("distances", [[]])[0]

    legal_results = []

    for document, metadata, distance in zip(
        documents,
        metadatas,
        distances
    ):

        metadata = metadata or {}

        legal_results.append({
            "text": document or "",
            "source": metadata.get("source", "Unknown"),
            "page": metadata.get("page", "Unknown"),
            "category": metadata.get("category", "Unknown"),
            "distance": distance
        })

    print(
        f"[Database] Found {len(legal_results)} passages.",
        flush=True
    )

    return legal_results


# ==========================================
# 7. COLLECT LEGAL CONTEXT
# ==========================================

def get_legal_context(question):

    results = search_legal_database(question)

    if not results:
        return None, []

    context_parts = []

    for index, result in enumerate(results, start=1):

        context_parts.append(
            f"""
Legal passage {index}

Source: {result['source']}
Page: {result['page']}
Category: {result['category']}

Content:
{result['text']}
"""
        )

    return "\n".join(context_parts), results


# ==========================================
# 8. GENERATE LEGAL ANSWER
# ==========================================

def reverse_geocode_location(lat: float, lon: float) -> dict:
    """Resolve latitude/longitude to a readable Indian/global place name via OpenStreetMap Nominatim."""
    if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
        raise ValueError("Invalid latitude or longitude values.")

    coord_label = f"{lat:.5f}, {lon:.5f}"

    try:
        response = requests.get(
            "https://nominatim.openstreetmap.org/reverse",
            params={
                "lat": lat,
                "lon": lon,
                "format": "jsonv2",
                "zoom": 14,
                "addressdetails": 1,
            },
            headers={
                "User-Agent": "AdvocAI-NyayaMithra/1.0 (legal-assistant-hackathon)"
            },
            timeout=10,
        )
        if not response.ok:
            raise RuntimeError(f"Nominatim HTTP {response.status_code}")

        payload = response.json()
        address = payload.get("address") or {}

        city = (
            address.get("city")
            or address.get("town")
            or address.get("village")
            or address.get("suburb")
            or address.get("county")
            or ""
        )
        district = (
            address.get("state_district")
            or address.get("county")
            or ""
        )
        state = address.get("state") or ""
        country = address.get("country") or ""
        postcode = address.get("postcode") or ""

        parts = [p for p in [city, state, country] if p]
        label = ", ".join(parts) if parts else (payload.get("display_name") or coord_label)

        return {
            "latitude": lat,
            "longitude": lon,
            "city": city,
            "district": district,
            "state": state,
            "country": country,
            "postcode": postcode,
            "display_name": payload.get("display_name") or label,
            "label": label,
            "geocoded": True,
        }
    except Exception as error:
        print(f"[Location] Reverse geocode fallback: {error}", flush=True)
        return {
            "latitude": lat,
            "longitude": lon,
            "city": "",
            "district": "",
            "state": "",
            "country": "",
            "postcode": "",
            "display_name": coord_label,
            "label": coord_label,
            "geocoded": False,
        }


def generate_legal_answer(question, legal_context, language="English", location=None):

    print("[Gemini] Preparing legal answer...", flush=True)

    is_telugu = (language or "").strip().lower().startswith("te")
    response_language = "Telugu" if is_telugu else "English"
    location_line = (
        f"\nUSER LOCATION:\n{location}\n"
        if location and str(location).strip()
        else ""
    )
    location_instruction = (
        "10. When helpful, tailor practical next steps (such as local police, "
        "District Court, or State Legal Services Authority) to the user's location, "
        "without inventing state-specific legal provisions.\n"
        if location_line
        else ""
    )

    prompt = f"""
You are Nyaya Mithra, an Indian legal information assistant.

Explain Indian law in simple and understandable {response_language}.

Use the retrieved legal documents below.

LEGAL DOCUMENTS:
{legal_context}
{location_line}
USER QUESTION:
{question}

INSTRUCTIONS:

1. Answer using the supplied legal documents.
2. Respond in simple, clear {response_language}.
3. Explain legal terms in simple {response_language}.
4. Mention Acts, sections and articles only when supported.
5. Never invent legal provisions or citations.
6. Clearly state when information is unavailable.
7. Distinguish source information from general explanation.
8. Provide practical next steps only when supported.
9. Explain that this is general legal information,
   not a substitute for advice from a qualified lawyer.
{location_instruction}
Provide a clear and structured answer.
"""

    response = retry_request(
        lambda: client.models.generate_content(
            model=GENERATION_MODEL,
            contents=prompt
        ),
        "GEMINI GENERATION"
    )

    if not response.text:
        raise ValueError("Gemini returned an empty response.")

    print("[Gemini] Answer generated successfully!", flush=True)

    return response.text


# ==========================================
# 9. MAIN CHATBOT FUNCTION
# ==========================================

def ask_mithra(question, language="English", location=None):

    start_time = time.time()

    if not question or not question.strip():
        return "Please enter a legal question."

    question = question.strip()
    target_language, _ = normalize_language(language=language)

    # Auto-respond in Telugu if user typed/spoke Telugu script
    has_telugu = contains_telugu(question)
    if has_telugu:
        target_language = "Telugu"

    search_question = question

    try:

        print("\n================================", flush=True)
        print(f"[1] Starting Nyaya Mithra AI ({target_language})...", flush=True)

        # Translate Telugu question to English for better ChromaDB search accuracy
        if has_telugu:
            try:
                search_question = sarvam_translate(
                    question,
                    source_language_code="te-IN",
                    target_language_code="en-IN",
                )
                print(f"[Translate] Query EN: {search_question}", flush=True)
            except Exception as translate_error:
                print(
                    f"[Translate] Falling back to original query: {translate_error}",
                    flush=True,
                )
                search_question = question

        legal_context, sources = get_legal_context(search_question)

        if not legal_context:
            if target_language == "Telugu":
                return (
                    "డేటాబేస్‌లో చట్టపరమైన పత్రాలు దొరకలేదు. "
                    "దయచేసి మీ చట్టపరమైన పత్రాలు జోడించబడ్డాయో లేదో తనిఖీ చేయండి."
                )
            return (
                "I could not find legal documents in the database. "
                "Please check whether your legal documents have been added."
            )

        print("[2] Legal documents retrieved.", flush=True)

        answer = generate_legal_answer(
            question,
            legal_context,
            language=target_language,
            location=location
        )

        if target_language == "Telugu":
            source_details = "\n\nసూచించిన మూలాలు:\n"
            for source in sources:
                source_details += (
                    f"- {source['source']}, "
                    f"పేజీ {source['page']}\n"
                )
        else:
            source_details = "\n\nSources retrieved:\n"
            for source in sources:
                source_details += (
                    f"- {source['source']}, "
                    f"Page {source['page']}\n"
                )

        elapsed = time.time() - start_time

        print(
            f"[3] Completed successfully in {elapsed:.2f} seconds.",
            flush=True
        )

        return answer + source_details

    except Exception as error:

        print(
            "[NYAYA MITHRA ERROR]",
            repr(error),
            flush=True
        )

        raise


# ==========================================
# 10. FASTAPI APPLICATION
# ==========================================

app = FastAPI(
    title="Nyaya Mithra AI",
    description="Indian Legal Information Assistant",
    version="1.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatRequest(BaseModel):
    question: str
    language: Optional[str] = "English"
    language_code: Optional[str] = "en-IN"
    location: Optional[str] = None


class TTSRequest(BaseModel):
    text: str
    language_code: Optional[str] = "en-IN"
    speaker: Optional[str] = None
    pace: Optional[float] = 1.0


class TranslateRequest(BaseModel):
    text: str
    source_language_code: Optional[str] = "auto"
    target_language_code: Optional[str] = "te-IN"
    mode: Optional[str] = "formal"


@app.get("/")
def home():

    return {
        "status": "success",
        "message": "Nyaya Mithra AI Backend is Running"
    }


@app.get("/health")
def health():

    return {
        "status": "success",
        "database_passages": collection.count()
    }


@app.post("/api/chat")
@app.post("/chat")
def chat(request: ChatRequest):

    if not request.question.strip():
        raise HTTPException(
            status_code=400,
            detail="Please enter a legal question."
        )

    try:

        resolved_lang, resolved_code = normalize_language(
            language=request.language,
            language_code=request.language_code,
        )
        if contains_telugu(request.question):
            resolved_lang, resolved_code = "Telugu", "te-IN"

        answer = ask_mithra(
            request.question,
            language=resolved_lang,
            location=request.location
        )

        return {
            "status": "success",
            "answer": answer,
            "language": resolved_lang,
            "language_code": resolved_code,
        }

    except Exception as error:

        print("[API ERROR]", repr(error), flush=True)

        raise HTTPException(
            status_code=500,
            detail="Unable to generate legal answer. Check backend terminal."
        )


@app.get("/api/location/reverse")
def reverse_location(lat: float, lon: float):
    try:
        return {
            "success": True,
            **reverse_geocode_location(lat, lon),
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/stt")
async def speech_to_text(
    file: UploadFile = File(...),
    language_code: Optional[str] = Form(None),
):
    try:
        audio_bytes = await file.read()
        result = sarvam_transcribe(
            audio_bytes=audio_bytes,
            filename=file.filename or "audio.webm",
            content_type=file.content_type or "audio/webm",
            language_code=language_code,
        )
        return {
            "success": True,
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        print("[STT ERROR]", repr(error), flush=True)
        raise HTTPException(status_code=500, detail=str(error))


@app.post("/api/tts")
def text_to_speech(request: TTSRequest):
    try:
        result = sarvam_tts(
            text=request.text,
            language_code=request.language_code or "en-IN",
            speaker=request.speaker,
            pace=request.pace or 1.0,
        )
        return {
            "success": True,
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        print("[TTS ERROR]", repr(error), flush=True)
        raise HTTPException(status_code=500, detail=str(error))


@app.post("/api/translate")
def translate_text(request: TranslateRequest):
    try:
        translated = sarvam_translate(
            text=request.text,
            source_language_code=request.source_language_code or "auto",
            target_language_code=request.target_language_code or "te-IN",
            mode=request.mode or "formal",
        )
        return {
            "success": True,
            "translated_text": translated,
        }
    except Exception as error:
        print("[TRANSLATE ERROR]", repr(error), flush=True)
        raise HTTPException(status_code=500, detail=str(error))


# ==========================================
# 11. RUN DIRECTLY
# ==========================================

if __name__ == "__main__":

    import uvicorn

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000,
        reload=False
    )
