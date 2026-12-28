# Stock Tracker — Node server + Python data proxy in one image
FROM node:22-slim

# Python + curl_cffi for the Yahoo data proxy
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt

# install dependencies first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci

# copy source and build the frontend
COPY . .
RUN npm --prefix web run build

# persistent database lives on the mounted volume
ENV DB_PATH=/data/data.sqlite
ENV NODE_ENV=production
ENV HOST=0.0.0.0

EXPOSE 3001
CMD ["sh", "-c", "python3 server/yproxy.py & exec node server/index.js"]
