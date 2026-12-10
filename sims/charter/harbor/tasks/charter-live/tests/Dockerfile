FROM node:22-slim

WORKDIR /tests

COPY engine/ /tests/engine/
COPY task-config.json verify.ts test.sh /tests/

RUN chmod +x /tests/test.sh \
    && mkdir -p /logs/verifier
