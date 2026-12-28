FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY download_models.py server.py ./
RUN python download_models.py && chmod -R a+rX /app

ENV PORT=7860
EXPOSE 7860

CMD ["python", "server.py"]
