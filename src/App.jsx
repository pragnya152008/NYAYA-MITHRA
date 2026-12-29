
import { useEffect, useRef, useState } from "react";
import "./App.css";

// FastAPI backend URL
const API =
  import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

// Sidebar menu
const menu = [
  ["dashboard", "▦", "Dashboard"],
  ["chat", "✧", "AI Legal Chatbot"],
  ["location", "⌖", "Nearby Legal Help"],
  ["upload", "⇧", "Document Upload"],
  ["review", "▤", "Legal Document Review"],
  ["acts", "§", "Acts & Articles"],
  ["judgments", "⚖", "Judgment Search"],
  ["summary", "☷", "Document Summary"],
  ["history", "◷", "History"]
];

// API request helper
async function request(path, options = {}) {
  let response;

  try {
    response = await fetch(`${API}${path}`, options);
  } catch (error) {
    throw new Error(
      `Cannot connect to backend at ${API}. Make sure FastAPI is running on port 8000.`
    );
  }

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("Backend returned an invalid response.");
  }

  if (!response.ok) {
    throw new Error(
      data.detail ||
      data.error ||
      data.message ||
      "Server error"
    );
  }

  return data;
}

// Detect Telugu Unicode characters
function containsTelugu(text) {
  return /[\u0C00-\u0C7F]/.test(String(text || ""));
}

// Get BCP-47 language code
function getLanguageCode(language) {
  return language === "Telugu" ? "te-IN" : "en-IN";
}

// Extract answer from API response
function getAnswer(data) {
  if (typeof data === "string") return data;

  return (
    data.answer ||
    data.response ||
    data.result ||
    data.summary ||
    data.review ||
    data.text ||
    JSON.stringify(data, null, 2)
  );
}

export default function App() {
  const [page, setPage] = useState("dashboard");
  const [language, setLanguage] = useState("English");

  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("");

  const [question, setQuestion] = useState("");

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "Hello! I am AdvocAI. Ask me your legal questions in English or Telugu."
    }
  ]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [file, setFile] = useState(null);
  const [documentText, setDocumentText] = useState("");
  const [output, setOutput] = useState("");

  const [searchQuery, setSearchQuery] = useState("");

  const [location, setLocation] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("advocai-location") || "null");
    } catch {
      return null;
    }
  });
  const [locating, setLocating] = useState(false);

  const [history, setHistory] = useState(() => {
    try {
      return JSON.parse(
        localStorage.getItem("advocai-history") || "[]"
      );
    } catch {
      return [];
    }
  });

  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const activeAudioRef = useRef(null);
  const ttsAbortRef = useRef(null);
  const messagesEndRef = useRef(null);
  const languageRef = useRef(language);
  const voiceEnabledRef = useRef(voiceEnabled);
  const busyRef = useRef(busy);
  const locationRef = useRef(location);
  const finalTranscriptRef = useRef("");
  const interimTranscriptRef = useRef("");
  const submittedVoiceRef = useRef(false);
  const hadSpeechErrorRef = useRef(false);
  const userStoppedRef = useRef(false);
  const voicesRef = useRef([]);
  const speakTimerRef = useRef(null);
  const speakingCancelledRef = useRef(false);

  // Keep latest values available inside voice event callbacks
  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    locationRef.current = location;
    try {
      if (location) {
        localStorage.setItem("advocai-location", JSON.stringify(location));
      } else {
        localStorage.removeItem("advocai-location");
      }
    } catch {
      // Ignore storage errors
    }
  }, [location]);

  // Preload available speech synthesis voices
  useEffect(() => {
    if (!window.speechSynthesis) return;

    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices() || [];
    };

    loadVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);

    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", loadVoices);
    };
  }, []);

  // Save chat history
  useEffect(() => {
    localStorage.setItem(
      "advocai-history",
      JSON.stringify(history.slice(0, 40))
    );
  }, [history]);

  // Scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({
      behavior: "smooth"
    });
  }, [messages]);

  function releaseMicrophone() {
    if (recordTimerRef.current) {
      clearTimeout(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }
  }

  function stopListeningSession() {
    userStoppedRef.current = true;
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
      return;
    }
    releaseMicrophone();
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    setListening(false);
    setVoiceStatus("");
  }

  // Stop voice services when component closes
  useEffect(() => {
    return () => {
      userStoppedRef.current = true;
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      }
      mediaRecorderRef.current = null;
      releaseMicrophone();
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      if (ttsAbortRef.current) {
        ttsAbortRef.current.abort();
        ttsAbortRef.current = null;
      }
      if (activeAudioRef.current) {
        activeAudioRef.current.pause();
        activeAudioRef.current = null;
      }
      if (speakTimerRef.current) {
        clearTimeout(speakTimerRef.current);
        speakTimerRef.current = null;
      }
      speakingCancelledRef.current = true;
      window.speechSynthesis?.cancel();
    };
  }, []);

  function stopSpeaking() {
    speakingCancelledRef.current = true;
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.src = "";
      activeAudioRef.current = null;
    }
    if (speakTimerRef.current) {
      clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    setVoiceStatus(prev =>
      prev.startsWith("Preparing voice") || prev.startsWith("Speaking")
        ? ""
        : prev
    );
  }

  function cleanTextForSpeech(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_`#>]+/g, " ")
      .replace(/^\s*[-•]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitTextIntoChunks(text, maxLength = 200) {
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return [];
    if (cleaned.length <= maxLength) return [cleaned];

    const sentences = cleaned.match(/[^.!?।\n]+[.!?।\n]*/g) || [cleaned];
    const chunks = [];
    let current = "";

    for (const rawSentence of sentences) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;

      if (sentence.length > maxLength) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        const words = sentence.split(/\s+/);
        for (const word of words) {
          if (!current) {
            current = word;
          } else if ((current + " " + word).length <= maxLength) {
            current += " " + word;
          } else {
            chunks.push(current);
            current = word;
          }
        }
      } else if (!current) {
        current = sentence;
      } else if ((current + " " + sentence).length <= maxLength) {
        current += " " + sentence;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }

    if (current) chunks.push(current);
    return chunks;
  }

  function pickVoice(targetLang) {
    const voices = voicesRef.current.length
      ? voicesRef.current
      : window.speechSynthesis?.getVoices() || [];

    if (!voices.length) return null;

    const normalized = targetLang.toLowerCase();
    const prefix = normalized.split("-")[0];

    return (
      voices.find(v => v.lang.toLowerCase() === normalized) ||
      voices.find(v => v.lang.toLowerCase().startsWith(normalized)) ||
      (prefix === "en"
        ? voices.find(v => v.lang.toLowerCase().startsWith("en-in")) ||
          voices.find(v => v.lang.toLowerCase().startsWith("en-gb")) ||
          voices.find(v => v.lang.toLowerCase().startsWith("en-us")) ||
          voices.find(v => v.lang.toLowerCase().startsWith("en"))
        : voices.find(v => v.lang.toLowerCase().startsWith(prefix))) ||
      null
    );
  }

  // BROWSER SPEECH SYNTHESIS FALLBACK
  function speakWithBrowser(text, targetLang) {
    if (!window.speechSynthesis) {
      setSpeaking(false);
      return;
    }

    const chunks = splitTextIntoChunks(text);
    if (!chunks.length) {
      setSpeaking(false);
      return;
    }

    const voice = pickVoice(targetLang);

    speakTimerRef.current = setTimeout(() => {
      speakTimerRef.current = null;
      if (speakingCancelledRef.current) return;

      let index = 0;

      const speakNext = () => {
        if (speakingCancelledRef.current || index >= chunks.length) {
          setSpeaking(false);
          return;
        }

        const speech = new SpeechSynthesisUtterance(chunks[index]);
        index += 1;

        speech.lang = targetLang;
        speech.rate = 0.95;

        if (voice) {
          speech.voice = voice;
        }

        speech.onstart = () => setSpeaking(true);

        speech.onend = () => {
          if (speakingCancelledRef.current) {
            setSpeaking(false);
            return;
          }
          speakNext();
        };

        speech.onerror = event => {
          if (
            event.error === "canceled" ||
            event.error === "interrupted"
          ) {
            setSpeaking(false);
            return;
          }
          setSpeaking(false);
          setError(
            `Unable to play voice reply (${event.error}). Check browser audio settings.`
          );
        };

        try {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
          window.speechSynthesis.speak(speech);
        } catch {
          setSpeaking(false);
        }
      };

      speakNext();
    }, 60);
  }

  // TEXT TO SPEECH (Sarvam AI Bulbul with browser fallback)
  async function speak(text, { force = false, languageCode } = {}) {
    if ((!force && !voiceEnabledRef.current) || !String(text || "").trim()) {
      return;
    }

    stopSpeaking();
    speakingCancelledRef.current = false;

    const targetLang = containsTelugu(text)
      ? "te-IN"
      : languageCode || getLanguageCode(languageRef.current);

    const controller = new AbortController();
    ttsAbortRef.current = controller;

    setSpeaking(true);
    setVoiceStatus(
      targetLang === "te-IN"
        ? "Preparing Telugu voice..."
        : "Preparing voice reply..."
    );

    try {
      const response = await fetch(`${API}/api/tts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          text,
          language_code: targetLang
        }),
        signal: controller.signal
      });

      const data = await response.json();
      if (!response.ok || !Array.isArray(data.audios) || !data.audios.length) {
        throw new Error(data.detail || "Sarvam TTS returned no audio.");
      }

      if (speakingCancelledRef.current) return;

      setVoiceStatus(
        targetLang === "te-IN"
          ? "Speaking Telugu reply..."
          : "Speaking reply..."
      );

      for (let i = 0; i < data.audios.length; i += 1) {
        if (speakingCancelledRef.current) break;

        const mime = data.mime_type || "audio/wav";
        const audio = new Audio(`data:${mime};base64,${data.audios[i]}`);
        activeAudioRef.current = audio;

        await new Promise((resolve, reject) => {
          audio.onended = resolve;
          audio.onerror = () =>
            reject(new Error("Audio playback failed."));
          audio.play().catch(reject);
        });
      }

      activeAudioRef.current = null;
      if (!speakingCancelledRef.current) {
        setSpeaking(false);
        setVoiceStatus("");
      }
    } catch (err) {
      if (err?.name === "AbortError" || speakingCancelledRef.current) {
        return;
      }
      setVoiceStatus("");
      speakWithBrowser(text, targetLang);
    } finally {
      if (ttsAbortRef.current === controller) {
        ttsAbortRef.current = null;
      }
    }
  }

  // BROWSER SPEECH RECOGNITION FALLBACK
  function startBrowserRecognition() {
    const SpeechRecognition =
      window.SpeechRecognition ||
      window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setError(
        "Voice input is not supported in this browser. Please use Chrome or Edge, or type your question."
      );
      return;
    }

    finalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    submittedVoiceRef.current = false;
    hadSpeechErrorRef.current = false;
    userStoppedRef.current = false;

    const recognition = new SpeechRecognition();
    const activeLanguage = languageRef.current;

    recognition.lang = getLanguageCode(activeLanguage);
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setListening(true);
      setVoiceStatus(
        activeLanguage === "Telugu"
          ? "Listening in Telugu... speak now."
          : "Listening... speak your question now."
      );
    };

    recognition.onresult = event => {
      let finalText = "";
      let interimText = "";

      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const part = result?.[0]?.transcript || "";
        if (result.isFinal) {
          finalText += part + " ";
        } else {
          interimText += part + " ";
        }
      }

      finalTranscriptRef.current = finalText.trim();
      interimTranscriptRef.current = interimText.trim();

      const combined = (
        finalTranscriptRef.current +
        " " +
        interimTranscriptRef.current
      ).trim();

      if (combined) {
        setQuestion(combined);
        setVoiceStatus(`Heard: "${combined}"`);
      }
    };

    recognition.onerror = event => {
      hadSpeechErrorRef.current = true;
      setListening(false);
      setVoiceStatus("");

      if (event.error === "aborted" && userStoppedRef.current) {
        return;
      }

      const messagesByError = {
        "no-speech":
          "No speech detected. Please speak clearly into your microphone and try again.",
        "audio-capture":
          "No microphone found. Check that your microphone is connected and enabled.",
        "not-allowed":
          "Microphone permission denied. Allow microphone access in your browser settings and try again.",
        "service-not-allowed":
          "Voice recognition service is blocked in your browser. Please allow it or type your question.",
        network:
          "Voice recognition needs an internet connection in this browser. Check your connection or type your question.",
        "language-not-supported":
          `Voice recognition for ${activeLanguage} is not supported in this browser.`
      };

      setError(
        messagesByError[event.error] ||
          `Microphone error: ${event.error}`
      );
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;

      const heard = (
        finalTranscriptRef.current ||
        interimTranscriptRef.current
      ).trim();

      setVoiceStatus("");

      if (heard && !submittedVoiceRef.current) {
        submittedVoiceRef.current = true;
        sendQuestion(heard, getLanguageCode(activeLanguage));
        return;
      }

      if (
        !hadSpeechErrorRef.current &&
        !userStoppedRef.current &&
        !heard
      ) {
        setError(
          "Could not capture any speech. Please try again and speak clearly into your microphone."
        );
      }
    };

    recognitionRef.current = recognition;

    try {
      recognition.start();
    } catch (err) {
      recognitionRef.current = null;
      setListening(false);
      setVoiceStatus("");
      setError(
        `Could not start microphone: ${err.message || "please try again."}`
      );
    }
  }

  // VOICE INPUT (Sarvam AI Saaras v4 via MediaRecorder)
  async function startListening() {
    setError("");

    if (listening) {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        setVoiceStatus("Transcribing with Sarvam AI...");
        mediaRecorderRef.current.stop();
        return;
      }
      userStoppedRef.current = true;
      setVoiceStatus("Processing your voice...");
      recognitionRef.current?.stop();
      return;
    }

    if (busyRef.current) {
      setError(
        "Please wait for the current answer to finish before speaking."
      );
      return;
    }

    stopSpeaking();

    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof window.MediaRecorder === "undefined"
    ) {
      startBrowserRecognition();
      return;
    }

    const activeLanguage = languageRef.current;
    const activeCode = getLanguageCode(activeLanguage);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });
      mediaStreamRef.current = stream;

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4"
      ];
      const mimeType =
        preferredTypes.find(type =>
          window.MediaRecorder.isTypeSupported?.(type)
        ) || "";

      const recorder = mimeType
        ? new window.MediaRecorder(stream, { mimeType })
        : new window.MediaRecorder(stream);

      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = event => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        releaseMicrophone();
        mediaRecorderRef.current = null;
        setListening(false);
        setVoiceStatus("");
        setError("Microphone recording failed. Please try again.");
      };

      recorder.onstop = async () => {
        const blobType =
          recorder.mimeType || mimeType || "audio/webm";
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        mediaRecorderRef.current = null;
        releaseMicrophone();
        setListening(false);

        if (!chunks.length) {
          setVoiceStatus("");
          setError("No audio was recorded. Please try again.");
          return;
        }

        const audioBlob = new Blob(chunks, { type: blobType });
        const ext = blobType.includes("ogg")
          ? "ogg"
          : blobType.includes("mp4")
          ? "m4a"
          : "webm";

        const form = new FormData();
        form.append("file", audioBlob, `recording.${ext}`);
        form.append("language_code", activeCode);

        setVoiceStatus(
          activeLanguage === "Telugu"
            ? "Transcribing Telugu audio..."
            : "Transcribing with Sarvam AI..."
        );

        try {
          const data = await request("/api/stt", {
            method: "POST",
            body: form
          });

          const transcript = (data.transcript || "").trim();
          setVoiceStatus("");

          if (!transcript) {
            setError(
              "Could not hear any speech. Please speak clearly and try again."
            );
            return;
          }

          setQuestion(transcript);
          sendQuestion(transcript, data.language_code || activeCode);
        } catch (err) {
          setVoiceStatus("");
          setError(`Voice transcription failed: ${err.message}`);
        }
      };

      recorder.start();
      setListening(true);
      setVoiceStatus(
        activeLanguage === "Telugu"
          ? "Listening in Telugu... click Stop when done."
          : "Listening in English... click Stop when done."
      );

      // Sarvam REST STT supports up to 30 seconds per clip
      recordTimerRef.current = setTimeout(() => {
        if (
          mediaRecorderRef.current &&
          mediaRecorderRef.current.state !== "inactive"
        ) {
          setVoiceStatus("Transcribing with Sarvam AI...");
          mediaRecorderRef.current.stop();
        }
      }, 28000);
    } catch (err) {
      releaseMicrophone();
      mediaRecorderRef.current = null;
      setListening(false);
      setVoiceStatus("");

      if (
        err?.name === "NotAllowedError" ||
        err?.name === "PermissionDeniedError"
      ) {
        setError(
          "Microphone permission denied. Allow microphone access in your browser settings and try again."
        );
        return;
      }

      if (err?.name === "NotFoundError") {
        setError(
          "No microphone found. Check that your microphone is connected and enabled."
        );
        return;
      }

      setError(
        `Could not access microphone: ${err?.message || "please try again."}`
      );
    }
  }

  // GPS LOCATION
  function detectLocation() {
    setError("");

    if (!navigator.geolocation) {
      setError(
        languageRef.current === "Telugu"
          ? "మీ బ్రౌజర్‌లో GPS లొకేషన్ సపోర్ట్ లేదు."
          : "GPS location is not supported in this browser."
      );
      return;
    }

    setLocating(true);

    navigator.geolocation.getCurrentPosition(
      async position => {
        const { latitude, longitude, accuracy } = position.coords;
        const fallbackLabel = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;

        try {
          const data = await request(
            `/api/location/reverse?lat=${encodeURIComponent(
              latitude
            )}&lon=${encodeURIComponent(longitude)}`
          );

          setLocation({
            latitude,
            longitude,
            accuracy: Math.round(accuracy || 0),
            city: data.city || "",
            district: data.district || "",
            state: data.state || "",
            country: data.country || "",
            postcode: data.postcode || "",
            display_name: data.display_name || fallbackLabel,
            label: data.label || fallbackLabel,
            updatedAt: new Date().toLocaleString()
          });
        } catch {
          setLocation({
            latitude,
            longitude,
            accuracy: Math.round(accuracy || 0),
            city: "",
            district: "",
            state: "",
            country: "",
            postcode: "",
            display_name: fallbackLabel,
            label: fallbackLabel,
            updatedAt: new Date().toLocaleString()
          });
        } finally {
          setLocating(false);
        }
      },
      geoError => {
        setLocating(false);
        const isTelugu = languageRef.current === "Telugu";

        const errorMap = {
          1: isTelugu
            ? "లొకేషన్ అనుమతి నిరాకరించబడింది. దయచేసి బ్రౌజర్ సెట్టింగ్‌లలో అనుమతించండి."
            : "Location permission denied. Allow location access in your browser settings and try again.",
          2: isTelugu
            ? "మీ GPS లొకేషన్ గుర్తించలేకపోయాము. దయచేసి మళ్ళీ ప్రయత్నించండి."
            : "Unable to determine your GPS location. Please check your device location settings.",
          3: isTelugu
            ? "లొకేషన్ అభ్యర్థన సమయం ముగిసింది. మళ్ళీ ప్రయత్నించండి."
            : "Location request timed out. Please try again."
        };

        setError(
          errorMap[geoError.code] ||
            `Location error: ${geoError.message}`
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 60000
      }
    );
  }

  function clearLocation() {
    setLocation(null);
  }

  // SEND CHAT MESSAGE
  async function sendQuestion(voiceText, overrideCode) {
    const text = (voiceText ?? question).trim();

    if (!text || busyRef.current) return;

    const detectedTelugu = containsTelugu(text);
    const activeLanguage = detectedTelugu
      ? "Telugu"
      : (overrideCode || "").toLowerCase().startsWith("te")
      ? "Telugu"
      : languageRef.current;
    const activeCode = getLanguageCode(activeLanguage);

    setError("");
    setQuestion("");

    setMessages(previous => [
      ...previous,
      { role: "user", text, language_code: activeCode }
    ]);

    busyRef.current = true;
    setBusy(true);

    try {
      const data = await request("/api/chat", {
        method: "POST",

        headers: {
          "Content-Type": "application/json"
        },

        body: JSON.stringify({
          question: text,
          language: activeLanguage,
          language_code: activeCode,
          location: locationRef.current?.label || undefined
        })
      });

      const answer = getAnswer(data);
      const replyCode = containsTelugu(answer)
        ? "te-IN"
        : data.language_code || activeCode;

      setMessages(previous => [
        ...previous,
        { role: "assistant", text: answer, language_code: replyCode }
      ]);

      setHistory(previous => [
        {
          question: text,
          answer,
          language_code: replyCode,
          date: new Date().toLocaleString()
        },
        ...previous
      ]);

      speak(answer, { languageCode: replyCode });

    } catch (err) {
      setQuestion(text);
      setError(
        `${err.message} Check whether your Python backend is running and has POST /api/chat.`
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // DOCUMENT UPLOAD
  async function uploadDocument() {
    if (!file) {
      setError("Please select a document.");
      return;
    }

    setBusy(true);
    setError("");
    setOutput("");

    const form = new FormData();
    form.append("file", file);

    try {
      const data = await request("/api/upload", {
        method: "POST",
        body: form
      });

      const text =
        data.text ||
        data.content ||
        data.extracted_text ||
        "";

      setDocumentText(text);
      setOutput(getAnswer(data));

    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // REVIEW OR SUMMARIZE DOCUMENT
  async function processDocument(type) {
    if (!file && !documentText.trim()) {
      setError(
        "Upload a document or paste its text first."
      );
      return;
    }

    setBusy(true);
    setError("");
    setOutput("");

    try {
      let data;

      if (file) {
        const form = new FormData();

        form.append("file", file);
        form.append("language", language);

        data = await request(
          type === "review"
            ? "/api/review"
            : "/api/summarize",
          {
            method: "POST",
            body: form
          }
        );

      } else {
        data = await request(
          type === "review"
            ? "/api/review"
            : "/api/summarize",
          {
            method: "POST",

            headers: {
              "Content-Type": "application/json"
            },

            body: JSON.stringify({
              text: documentText,
              language
            })
          }
        );
      }

      setOutput(getAnswer(data));

    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // LEGAL SEARCH
  async function searchLegal(type) {
    if (!searchQuery.trim()) {
      setError("Enter something to search.");
      return;
    }

    setBusy(true);
    setError("");
    setOutput("");

    try {
      const path =
        type === "acts"
          ? "/api/search/acts"
          : "/api/search/judgments";

      const data = await request(path, {
        method: "POST",

        headers: {
          "Content-Type": "application/json"
        },

        body: JSON.stringify({
          query: searchQuery,
          language
        })
      });

      setOutput(getAnswer(data));

    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const pageTitle =
    menu.find(item => item[0] === page)?.[2] ||
    "Dashboard";

  return (
    <div className="app-shell">

      <aside className="sidebar">

        <div className="brand">
          <div className="brand-mark">⚖</div>

          <div>
            <strong>AdvocAI</strong>
            <span>LEGAL INTELLIGENCE</span>
          </div>
        </div>

        <p className="nav-label">MAIN MENU</p>

        <nav className="nav-list">
          {menu.map(([id, icon, label]) => (
            <button
              key={id}
              className={`nav-item ${
                page === id ? "active" : ""
              }`}
              onClick={() => {
                if (id !== "chat" && listening) {
                  stopListeningSession();
                }
                setPage(id);
                setError("");
              }}
            >
              <span className="nav-icon">{icon}</span>
              {label}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <span className="online-dot"></span>
          Legal research workspace
          <small>AdvocAI © 2026</small>
        </div>

      </aside>

      <main className="main-area">

        <header className="topbar">

          <div>
            <span className="eyebrow">
              WORKSPACE / {pageTitle.toUpperCase()}
            </span>

            <h1>{pageTitle}</h1>
          </div>

          <div className="top-actions">

            <button
              type="button"
              className={`location-pill ${location ? "active" : ""}`}
              onClick={() => {
                if (location) {
                  setPage("location");
                } else {
                  detectLocation();
                }
              }}
              disabled={locating}
              title={
                location
                  ? `GPS: ${location.display_name}`
                  : "Detect your GPS location"
              }
            >
              ⌖{" "}
              {locating
                ? language === "Telugu"
                  ? "గుర్తిస్తోంది..."
                  : "Locating..."
                : location
                ? location.city || location.label
                : language === "Telugu"
                ? "GPS లొకేషన్"
                : "Use GPS"}
            </button>

            <label className="language-select">
              Language

              <select
                value={language}
                onChange={e => setLanguage(e.target.value)}
              >
                <option value="English">English</option>
                <option value="Telugu">Telugu (తెలుగు)</option>
              </select>
            </label>

            <span className="secure-pill">
              ● Secure workspace
            </span>

          </div>

        </header>

        <section className="page-content">

          {error && (
            <div className="alert">
              {error}

              <button onClick={() => setError("")}>
                ×
              </button>
            </div>
          )}

          {/* DASHBOARD */}
          {page === "dashboard" && (
            <>
              <div className="hero-card">

                <div>
                  <span className="eyebrow light">
                    YOUR LEGAL WORKSPACE
                  </span>

                  <h2>
                    Research smarter.
                    <br />
                    Understand better.
                  </h2>

                  <p>
                    Explore legal information, review documents
                    and simplify complex legal language with AI.
                  </p>

                  <button
                    className="primary-btn"
                    onClick={() => setPage("chat")}
                  >
                    Start Legal Research →
                  </button>
                </div>

                <div className="hero-symbol">⚖</div>

              </div>

              <div className="section-heading">
                <div>
                  <span className="eyebrow">
                    TOOLS & SERVICES
                  </span>

                  <h2>Your workspace</h2>
                </div>
              </div>

              <div className="feature-grid">
                {menu.slice(1).map(([id, icon, label]) => (
                  <button
                    className="feature-card"
                    key={id}
                    onClick={() => setPage(id)}
                  >
                    <span className="feature-icon">
                      {icon}
                    </span>

                    <strong>{label}</strong>

                    <span className="feature-arrow">↗</span>

                    <p>
                      Explore this AdvocAI feature.
                    </p>
                  </button>
                ))}
              </div>

              <p className="disclaimer">
                AdvocAI provides general legal information for
                educational and research purposes. It is not a
                substitute for advice from a qualified lawyer.
              </p>
            </>
          )}

          {/* CHATBOT */}
          {page === "chat" && (
            <div className="workspace-card">

              <div className="panel-heading">
                <div>
                  <span className="eyebrow">
                    BILINGUAL AI ASSISTANT
                  </span>

                  <h2>Ask AdvocAI</h2>

                  <p>
                    {language === "Telugu"
                      ? "ఇంగ్లీష్ లేదా తెలుగులో చట్టపరమైన ప్రశ్నలను అడగండి (Sarvam AI వాయిస్ సపోర్ట్)."
                      : "Ask questions in English or Telugu (powered by Sarvam AI voice)."}
                  </p>
                </div>

                <span className="assistant-badge">
                  ✧ AI Assistant
                </span>
              </div>

              <div className="voice-bar">

                <div>
                  <strong>Voice Assistant</strong>

                  <small>
                    {voiceStatus ||
                      (listening
                        ? "Listening..."
                        : speaking
                        ? "Speaking reply..."
                        : "Talk or type your question")}
                  </small>
                </div>

                <button
                  type="button"
                  className={`voice-btn ${
                    listening ? "listening" : ""
                  }`}
                  onClick={startListening}
                  disabled={busy && !listening}
                >
                  {listening
                    ? "■ Stop listening"
                    : "🎙 Speak"}
                </button>

                <label className="toggle-label">
                  <input
                    type="checkbox"
                    checked={voiceEnabled}
                    onChange={e =>
                      setVoiceEnabled(e.target.checked)
                    }
                  />

                  Speak replies
                </label>

                <button
                  type="button"
                  className="text-btn"
                  onClick={stopSpeaking}
                >
                  Stop audio
                </button>

              </div>

              <div className="chat-location-bar">
                <span>
                  ⌖{" "}
                  {location
                    ? language === "Telugu"
                      ? `లొకేషన్: ${location.label}`
                      : `Location: ${location.label}`
                    : language === "Telugu"
                    ? "ప్రాంతీయ చట్ట సహాయం కోసం GPS లొకేషన్ జోడించండి."
                    : "Add GPS location for region-aware legal help."}
                </span>

                <div>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={detectLocation}
                    disabled={locating}
                  >
                    {locating
                      ? language === "Telugu"
                        ? "గుర్తిస్తోంది..."
                        : "Detecting..."
                      : location
                      ? language === "Telugu"
                        ? "అప్‌డేట్"
                        : "Refresh"
                      : language === "Telugu"
                      ? "GPS ప్రారంభించండి"
                      : "Enable GPS"}
                  </button>

                  {location && (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => setPage("location")}
                    >
                      {language === "Telugu"
                        ? "సమీప సహాయం →"
                        : "Nearby help →"}
                    </button>
                  )}
                </div>
              </div>

              <div className="messages">

                {messages.map((message, index) => (
                  <div
                    key={index}
                    className={`message-row ${message.role}`}
                  >

                    <div className="avatar">
                      {message.role === "assistant"
                        ? "⚖"
                        : "You"}
                    </div>

                    <div className="message-bubble">

                      <span className="message-author">
                        {message.role === "assistant"
                          ? "AdvocAI"
                          : "You"}
                      </span>

                      <p>{message.text}</p>

                      {message.role === "assistant" && (
                        <button
                          type="button"
                          className="speak-link"
                          onClick={() =>
                            speak(message.text, {
                              force: true,
                              languageCode: message.language_code
                            })
                          }
                        >
                          {message.language_code === "te-IN" ||
                          containsTelugu(message.text)
                            ? "▶ వినండి (Listen)"
                            : "▶ Listen"}
                        </button>
                      )}

                    </div>

                  </div>
                ))}

                {busy && (
                  <div className="loading-line">
                    {language === "Telugu"
                      ? "AdvocAI సమాధానం సిద్ధం చేస్తోంది..."
                      : "AdvocAI is preparing an answer..."}
                  </div>
                )}

                <div ref={messagesEndRef}></div>

              </div>

              <form
                className="chat-composer"
                onSubmit={e => {
                  e.preventDefault();
                  sendQuestion();
                }}
              >

                <input
                  value={question}
                  onChange={e => setQuestion(e.target.value)}
                  placeholder={
                    language === "Telugu"
                      ? "మీ ప్రశ్నను ఇక్కడ టైప్ చేయండి..."
                      : "Type your legal question here..."
                  }
                />

                <button
                  className="primary-btn"
                  disabled={busy || !question.trim()}
                >
                  Send ↑
                </button>

              </form>

              <p className="small-note">
                General legal information only. Verify important
                matters with official sources or a qualified lawyer.
              </p>

            </div>
          )}

          {/* NEARBY LEGAL HELP / GPS LOCATION */}
          {page === "location" && (
            <ToolPanel
              title={
                language === "Telugu"
                  ? "GPS లొకేషన్ & సమీప న్యాయ సహాయం"
                  : "GPS Location & Nearby Legal Help"
              }
              description={
                language === "Telugu"
                  ? "మీ ప్రస్తుత లొకేషన్‌ను గుర్తించి సమీప పోలీస్ స్టేషన్, కోర్టు మరియు న్యాయ సహాయ కేంద్రాలను కనుగొనండి."
                  : "Detect your current GPS location to find nearby police stations, courts, lawyers, and legal aid centers."
              }
            >
              <div className="location-actions">
                <button
                  type="button"
                  className="primary-btn"
                  onClick={detectLocation}
                  disabled={locating}
                >
                  {locating
                    ? language === "Telugu"
                      ? "లొకేషన్ గుర్తిస్తోంది..."
                      : "Detecting GPS..."
                    : location
                    ? language === "Telugu"
                      ? "⌖ లొకేషన్ అప్‌డేట్ చేయండి"
                      : "⌖ Refresh GPS location"
                    : language === "Telugu"
                    ? "⌖ నా GPS లొకేషన్ గుర్తించండి"
                    : "⌖ Detect my GPS location"}
                </button>

                {location && (
                  <button
                    type="button"
                    className="voice-btn"
                    onClick={clearLocation}
                  >
                    {language === "Telugu"
                      ? "లొకేషన్ తొలగించండి"
                      : "Clear location"}
                  </button>
                )}
              </div>

              {location ? (
                <>
                  <div className="location-card">
                    <div className="location-summary">
                      <span className="eyebrow">
                        {language === "Telugu"
                          ? "గుర్తించిన లొకేషన్"
                          : "DETECTED LOCATION"}
                      </span>
                      <h3>{location.label}</h3>
                      <p>{location.display_name}</p>
                    </div>

                    <div className="location-meta-grid">
                      <div>
                        <small>
                          {language === "Telugu"
                            ? "అక్షాంశం / రేఖాంశం"
                            : "COORDINATES"}
                        </small>
                        <strong>
                          {location.latitude.toFixed(5)},{" "}
                          {location.longitude.toFixed(5)}
                        </strong>
                      </div>
                      <div>
                        <small>
                          {language === "Telugu" ? "ఖచ్చితత్వం" : "ACCURACY"}
                        </small>
                        <strong>
                          {location.accuracy ? `±${location.accuracy} m` : "—"}
                        </strong>
                      </div>
                      <div>
                        <small>
                          {language === "Telugu" ? "రాష్ట్రం" : "STATE"}
                        </small>
                        <strong>{location.state || "—"}</strong>
                      </div>
                      <div>
                        <small>
                          {language === "Telugu" ? "అప్‌డేట్ సమయం" : "UPDATED"}
                        </small>
                        <strong>{location.updatedAt || "—"}</strong>
                      </div>
                    </div>
                  </div>

                  <div className="map-frame-wrap">
                    <iframe
                      title="GPS Location Map"
                      className="map-frame"
                      loading="lazy"
                      src={`https://www.openstreetmap.org/export/embed.html?bbox=${
                        location.longitude - 0.02
                      },${location.latitude - 0.015},${
                        location.longitude + 0.02
                      },${location.latitude + 0.015}&layer=mapnik&marker=${
                        location.latitude
                      },${location.longitude}`}
                    />
                  </div>

                  <div className="nearby-grid">
                    {[
                      [
                        "police station",
                        "Police Stations",
                        "సమీప పోలీస్ స్టేషన్లు"
                      ],
                      [
                        "district court",
                        "Courts & District Courts",
                        "సమీప కోర్టులు"
                      ],
                      [
                        "legal aid center DLSA",
                        "Legal Aid Centers",
                        "న్యాయ సహాయ కేంద్రాలు"
                      ],
                      [
                        "advocate lawyer office",
                        "Lawyers & Advocates",
                        "సమీప న్యాయవాదులు"
                      ]
                    ].map(([query, enLabel, teLabel]) => (
                      <a
                        key={query}
                        className="nearby-card"
                        href={`https://www.google.com/maps/search/${encodeURIComponent(
                          query
                        )}/@${location.latitude},${location.longitude},14z`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <strong>
                          {language === "Telugu" ? teLabel : enLabel}
                        </strong>
                        <span>
                          {language === "Telugu"
                            ? "Google Maps లో తెరవండి ↗"
                            : "Open in Google Maps ↗"}
                        </span>
                      </a>
                    ))}
                  </div>
                </>
              ) : (
                <div className="empty-state">
                  <h3>
                    {language === "Telugu"
                      ? "ఇంకా లొకేషన్ గుర్తించలేదు"
                      : "No location detected yet"}
                  </h3>
                  <p>
                    {language === "Telugu"
                      ? "సమీప న్యాయ సహాయం మరియు ప్రాంతీయ AI సమాధానాల కోసం పైన ఉన్న బటన్‌ను క్లిక్ చేయండి."
                      : "Click Detect my GPS location to see your map, nearby courts, police stations, and enable location-aware chatbot answers."}
                  </p>
                </div>
              )}
            </ToolPanel>
          )}

          {/* DOCUMENT UPLOAD */}
          {page === "upload" && (
            <ToolPanel
              title="Upload a legal document"
              description="Choose a PDF, DOC, DOCX or TXT file."
            >

              <DocumentInput
                file={file}
                setFile={setFile}
                documentText={documentText}
                setDocumentText={setDocumentText}
              />

              <button
                className="primary-btn"
                onClick={uploadDocument}
                disabled={busy}
              >
                {busy ? "Uploading..." : "Upload document →"}
              </button>

              <OutputBox output={output} />

            </ToolPanel>
          )}

          {/* DOCUMENT REVIEW */}
          {page === "review" && (
            <ToolPanel
              title="Legal Document Review"
              description="Upload or paste a document for AI review."
            >

              <DocumentInput
                file={file}
                setFile={setFile}
                documentText={documentText}
                setDocumentText={setDocumentText}
              />

              <button
                className="primary-btn"
                onClick={() => processDocument("review")}
                disabled={busy}
              >
                {busy ? "Reviewing..." : "Review document →"}
              </button>

              <OutputBox output={output} />

            </ToolPanel>
          )}

          {/* DOCUMENT SUMMARY */}
          {page === "summary" && (
            <ToolPanel
              title="Document Summary"
              description="Generate a simple overview of your document."
            >

              <DocumentInput
                file={file}
                setFile={setFile}
                documentText={documentText}
                setDocumentText={setDocumentText}
              />

              <button
                className="primary-btn"
                onClick={() => processDocument("summary")}
                disabled={busy}
              >
                {busy ? "Summarising..." : "Generate summary →"}
              </button>

              <OutputBox output={output} />

            </ToolPanel>
          )}

          {/* ACTS AND JUDGMENTS */}
          {(page === "acts" || page === "judgments") && (
            <ToolPanel
              title={
                page === "acts"
                  ? "Search Acts & Articles"
                  : "Judgment Search"
              }
              description="Enter a legal topic, Act, section or case keyword."
            >

              <div className="search-row">

                <input
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Enter your search..."
                />

                <button
                  className="primary-btn"
                  onClick={() => searchLegal(page)}
                  disabled={busy}
                >
                  {busy ? "Searching..." : "Search →"}
                </button>

              </div>

              <OutputBox output={output} />

            </ToolPanel>
          )}

          {/* HISTORY */}
          {page === "history" && (
            <div className="workspace-card">

              <div className="panel-heading">

                <div>
                  <span className="eyebrow">
                    YOUR ACTIVITY
                  </span>

                  <h2>Chat History</h2>
                </div>

                <button
                  className="text-btn"
                  onClick={() => setHistory([])}
                >
                  Clear history
                </button>

              </div>

              {history.length ? (
                <div className="history-list">

                  {history.map((item, index) => (
                    <button
                      className="history-item"
                      key={index}
                      onClick={() => {
                        setMessages([
                          {
                            role: "user",
                            text: item.question
                          },
                          {
                            role: "assistant",
                            text: item.answer,
                            language_code:
                              item.language_code ||
                              (containsTelugu(item.answer) ? "te-IN" : "en-IN")
                          }
                        ]);

                        setPage("chat");
                      }}
                    >

                      <strong>{item.question}</strong>

                      <small>{item.date}</small>

                      <span>Open conversation →</span>

                    </button>
                  ))}

                </div>
              ) : (
                <div className="empty-state">
                  <h3>No history yet</h3>
                  <p>
                    Your conversations will appear here.
                  </p>
                </div>
              )}

            </div>
          )}

        </section>

        <footer className="footer">
          AdvocAI • Legal Intelligence Workspace • General information, not legal advice
        </footer>

      </main>

    </div>
  );
}

// TOOL PANEL
function ToolPanel({ title, description, children }) {
  return (
    <div className="workspace-card tool-panel">

      <span className="eyebrow">
        LEGAL WORKSPACE
      </span>

      <h2>{title}</h2>

      <p className="panel-description">
        {description}
      </p>

      {children}

    </div>
  );
}

// DOCUMENT INPUT
function DocumentInput({
  file,
  setFile,
  documentText,
  setDocumentText
}) {
  return (
    <>
      <label className="drop-zone">

        <span className="upload-icon">⇧</span>

        <strong>
          {file ? file.name : "Choose a document"}
        </strong>

        <small>PDF, DOC, DOCX or TXT</small>

        <input
          type="file"
          accept=".pdf,.doc,.docx,.txt"
          onChange={e =>
            setFile(e.target.files[0] || null)
          }
        />

      </label>

      <label className="field-label">
        Or paste document text
      </label>

      <textarea
        className="document-text"
        value={documentText}
        onChange={e => setDocumentText(e.target.value)}
        placeholder="Paste document text here..."
      />
    </>
  );
}

// OUTPUT BOX
function OutputBox({ output }) {
  if (!output) return null;

  return (
    <div className="output-box">

      <div className="output-title">
        AI Result
      </div>

      <pre>{output}</pre>

    </div>
  );
}
