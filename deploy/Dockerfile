# Build from the repository root:
#   docker build -f deploy/Dockerfile -t mlirviz .
#   docker run -p 8080:8080 mlirviz
FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY web/ /usr/share/nginx/html/
EXPOSE 8080
