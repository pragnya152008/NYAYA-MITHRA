
from typing import Optional
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from ai_engine import ask_mithra, reverse_geocode_location
from sarvam_service import (
    contains_telugu,
    normalize_language,
    sarvam_transcribe,
    sarvam_translate,
    sarvam_tts,
)
import traceback

# Create FastAPI application
app = FastAPI(
    title="Nyaya Mithra API",
    description="AI-powered Indian Legal Assistant",
    version="1.0"
)

# Allow frontend to communicate with backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173"
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Request format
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


# Home route
@app.get("/")
def home():
    return {
        "message": "Welcome to Nyaya Mithra AI!",
        "status": "Backend is running"
    }


# Chat API
@app.post("/api/chat")
@app.post("/chat")
def chat(request: ChatRequest):

    try:
        question = request.question.strip()

        if not question:
            raise HTTPException(
                status_code=400,
                detail="Please enter a question."
            )

        resolved_language, resolved_code = normalize_language(
            language=request.language,
            language_code=request.language_code,
        )
        if contains_telugu(question):
            resolved_language, resolved_code = "Telugu", "te-IN"

        print(f"Received question ({resolved_language}):", question)

        # Generate AI answer
        answer = ask_mithra(
            question,
            language=resolved_language,
            location=request.location
        )

        if not answer:
            raise HTTPException(
                status_code=500,
                detail="AI engine returned an empty answer."
            )

        print("Answer generated successfully.")

        return {
            "success": True,
            "question": question,
            "answer": answer,
            "language": resolved_language,
            "language_code": resolved_code,
        }

    except HTTPException:
        raise

    except Exception as error:
        print("API ERROR:", error)
        traceback.print_exc()

        raise HTTPException(
            status_code=500,
            detail=str(error)
        )


# Reverse geocode GPS coordinates to city/state/country
@app.get("/api/location/reverse")
def reverse_location(lat: float, lon: float):
    try:
        return {
            "success": True,
            **reverse_geocode_location(lat, lon),
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


# Sarvam AI Speech-to-Text (English & Telugu)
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
        print(
            f"STT ({result['language_code']}):",
            result["transcript"]
        )
        return {
            "success": True,
            **result,
        }

    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    except Exception as error:
        print("STT ERROR:", error)
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(error))


# Sarvam AI Text-to-Speech (English & Telugu)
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
        print("TTS ERROR:", error)
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(error))


# Sarvam AI Translation (English <-> Telugu)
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
        print("TRANSLATE ERROR:", error)
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(error))


# Run server
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000
    )
