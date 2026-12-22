# The base production's frontend image is built on: NOT written here. deploy-rolling.test.sh reads the
# FROM line of infrastructure/local/Dockerfile.frontend and passes it as NGINX_IMAGE, so a Dependabot
# digest bump of that file is the only edit (deploy-replace.test.sh asserts this line stays a bare
# ${NGINX_IMAGE}). No default on purpose: a build without the argument fails instead of drifting.
ARG NGINX_IMAGE
FROM ${NGINX_IMAGE}
ARG VERSION
# frontend.conf reads the target lists; frontend-upstream-lists.conf is an image of 1.6.2 (its
# `upstream` lists), frontend-pre-rotation.conf one from before any list.
ARG CONF=frontend.conf
COPY ${CONF} /etc/nginx/conf.d/default.conf
# A layer per version, so two releases are two images, as they are in production.
RUN echo "${VERSION}" > /etc/nginx/fixture-version
# NOT ROOT, as production's is (Dockerfile.frontend): without this the fixture ran a stock root nginx,
# whose workers the rolling read sees whatever the capabilities, and CI never met the `?` that a file
# capability on the binary caused on dev (1.12.1-alpha.7). Same uid model, same pid path; port 80 comes
# from the compose `sysctls` of the fixture, as in production. A `setcap` here must turn the test red.
RUN sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
    && chown -R nginx:nginx /var/cache/nginx /etc/nginx/conf.d \
    && rm -f /tmp/nginx.pid
USER nginx
