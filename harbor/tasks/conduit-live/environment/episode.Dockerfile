FROM node:22-slim

COPY server/ /opt/conduit/

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
