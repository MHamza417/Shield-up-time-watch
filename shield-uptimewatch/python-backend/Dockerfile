FROM node:22-bookworm-slim AS lighthouse-deps

WORKDIR /lighthouse-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CHROME_PATH=/usr/bin/chromium

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=lighthouse-deps /usr/local/bin/node /usr/local/bin/node
COPY --from=lighthouse-deps /lighthouse-deps/node_modules ./node_modules
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
