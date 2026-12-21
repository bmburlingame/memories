# Photo Vault processing image: Node 22 + sharp. HEIC/HEVC is decoded with heic-convert
# because sharp prebuilt binaries cannot read iPhone HEVC photos.
# Build from the repo root after `npm run build -w apps/processing`:
#   docker build -f apps/processing/Dockerfile -t photovault-processing apps/processing

FROM public.ecr.aws/lambda/nodejs:22

RUN dnf install -y gcc-c++ make cmake pkgconfig \
    libde265-devel libheif-devel libjpeg-turbo-devel libpng-devel libwebp-devel \
    && dnf clean all

WORKDIR ${LAMBDA_TASK_ROOT}

COPY image/index.mjs ./index.mjs
COPY package.runtime.json ./package.json

RUN npm install --omit=dev

CMD ["index.handler"]
