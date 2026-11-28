# Full multi-runtime container for Code-D-Buggy Spring Boot Backend
# Includes: Eclipse Temurin JDK 25 LTS, Maven, Node.js 26 LTS (Lithium), Python 3, GCC/G++ + GDB, Go + Delve, Rust
FROM node:26-bookworm AS node26
FROM maven:3.9.9-eclipse-temurin-25

COPY --from=node26 /usr/local/bin/node /usr/local/bin/node
COPY --from=node26 /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip \
    gcc g++ gdb \
    golang-go \
    rustc cargo \
    libatomic1 curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN go install github.com/go-delve/delve/cmd/dlv@latest
ENV PATH="/root/go/bin:${PATH}"

WORKDIR /app
COPY pom.xml ./
COPY src ./src
COPY tracers ./tracers
RUN mvn -q -DskipTests package

EXPOSE 9080
CMD ["java", "-jar", "target/code-d-buggy-backend-2.0.0.jar"]
