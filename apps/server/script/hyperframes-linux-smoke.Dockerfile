FROM hf-linux-dev-probe:bookworm-arm64@sha256:6e6e4ab3ebcfc4f369138431dd4118e34b8cfa023ccf73c5d0074898e4752efd

# Staging may use the network; the actual smoke runs in a separate offline container.
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/hyperframes-smoke
RUN npm install --ignore-scripts --no-audit --no-fund --save-exact @hyperframes/producer@0.10.67 \
    && npm cache clean --force \
    && install -d -m 0700 /outside-sentinel \
    && printf H > /outside-sentinel/read-marker
USER 65534:65534
