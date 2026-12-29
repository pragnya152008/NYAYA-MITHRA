
import os
from pathlib import Path

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pypdf import PdfReader
import chromadb

# 1. Load API key
BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

api_key = os.getenv("GEMINI_API_KEY")

if not api_key:
    raise ValueError("GEMINI_API_KEY missing in .env file")

# 2. Connect to Gemini
client = genai.Client(api_key=api_key)

# 3. Create ChromaDB storage
db = chromadb.PersistentClient(
    path=str(BASE_DIR / "chroma_db")
)

collection = db.get_or_create_collection(
    name="nyayamitra_legal_docs"
)

# 4. Find legal documents
acts_folder = BASE_DIR / "legal_data" / "acts"


def split_text(text, size=1200, overlap=200):
    chunks = []
    start = 0

    while start < len(text):
        chunk = text[start:start + size].strip()

        if chunk:
            chunks.append(chunk)

        start += size - overlap

    return chunks


# 5. Generate Gemini embeddings
def create_embedding(text):
    response = client.models.embed_content(
        model="gemini-embedding-001",
        contents=text,
        config=types.EmbedContentConfig(
            task_type="RETRIEVAL_DOCUMENT",
            output_dimensionality=768
        )
    )

    return response.embeddings[0].values


# 6. Read and store PDF
def process_pdf(pdf_path):

    print(f"\nReading PDF: {pdf_path.name}")

    reader = PdfReader(str(pdf_path))
    total_pages = 0

    for page_number, page in enumerate(reader.pages, start=1):

        text = page.extract_text()

        if not text or not text.strip():
            print(f"Page {page_number}: No selectable text")
            continue

        chunks = split_text(text)

        for chunk_number, chunk in enumerate(chunks):

            document_id = (
                f"{pdf_path.name}_{page_number}_{chunk_number}"
            )

            embedding = create_embedding(chunk)

            collection.upsert(
                ids=[document_id],
                documents=[chunk],
                embeddings=[embedding],
                metadatas=[{
                    "category": "acts",
                    "source": pdf_path.name,
                    "page": page_number
                }]
            )

        total_pages += 1
        print(f"Processed page {page_number}")

    print(f"Finished: {pdf_path.name}")
    print(f"Pages with text: {total_pages}")


# 7. Main program
def main():

    print("NYAYAMITRA LEGAL DOCUMENT PROCESSING")
    print("------------------------------------")

    if not acts_folder.exists():
        print("Acts folder not found!")
        return

    pdf_files = list(acts_folder.glob("*.pdf"))

    if not pdf_files:
        print("No PDF files found in acts folder!")
        return

    for pdf in pdf_files:
        process_pdf(pdf)

    print("\nSUCCESS! Legal documents processed.")
    print("Total database passages:", collection.count())


if __name__ == "__main__":
    main()

