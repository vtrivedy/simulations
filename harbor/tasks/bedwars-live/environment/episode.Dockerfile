FROM node:22-slim

COPY server/ /opt/bedwars/

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
