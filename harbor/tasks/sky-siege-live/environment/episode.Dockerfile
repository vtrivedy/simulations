FROM node:22-slim

COPY server/ /opt/sky-siege/

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
