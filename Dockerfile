# NETLAB web app: builds the React frontend, then serves it and the API from one FastAPI process.
# (node-image/Dockerfile is a different image: the Linux node used by Docker grading.)
FROM node:24-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# type checking is done in development (npm run build); the image only needs the bundle
RUN npx vite build

FROM python:3.13-slim
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=web /web/dist /app/frontend/dist
# no Docker engine in this container: grading uses the simulator
ENV NETLAB_SKIP_DOCKER_CLEANUP=1 PYTHONUNBUFFERED=1
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
