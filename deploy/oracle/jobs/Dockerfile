FROM node:22-bookworm-slim AS node
FROM mcr.microsoft.com/dotnet/sdk:10.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 git tzdata ca-certificates tar gzip util-linux && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY gh job.sh update.py /usr/local/bin/
RUN chmod 755 /usr/local/bin/gh /usr/local/bin/job.sh && node --version && python3 --version
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 HOME=/cache NUGET_PACKAGES=/cache/nuget NODE_NO_WARNINGS=1
ENTRYPOINT ["/usr/local/bin/job.sh"]
