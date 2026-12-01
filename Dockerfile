# syntax=docker/dockerfile:1

# Imagem unica: SPA + API (ADR-0031). Build a partir da raiz do repositorio:
#   docker build -t gestao-de-eventos .
# gestao-de-eventos/Dockerfile (so' backend) continua servindo o Render ate' a virada.

# ---- frontend ----
FROM node:24-slim AS frontend
WORKDIR /frontend

COPY frontend/package.json frontend/package-lock.json ./
# --legacy-peer-deps: o package-lock.json foi gerado com a flag (ver frontend/README.md)
RUN npm ci --legacy-peer-deps

COPY frontend/ .
RUN npm run build

# ---- backend ----
FROM eclipse-temurin:21-jdk AS build
WORKDIR /build

COPY gestao-de-eventos/mvnw .
COPY gestao-de-eventos/.mvn .mvn
COPY gestao-de-eventos/pom.xml .
RUN chmod +x mvnw && ./mvnw --batch-mode dependency:go-offline

COPY gestao-de-eventos/src src
COPY --from=frontend /frontend/dist src/main/resources/static
RUN ./mvnw --batch-mode clean package -DskipTests

# ---- runtime ----
FROM eclipse-temurin:21-jre
WORKDIR /app

COPY --from=build /build/target/*.jar app.jar

ENV SPRING_PROFILES_ACTIVE=prod
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
