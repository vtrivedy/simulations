FROM node:22-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends bash curl ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

RUN mkdir -p /logs/artifacts
