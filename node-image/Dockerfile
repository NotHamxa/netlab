# A NETLAB node (host or router): tiny Linux with the usual networking tools.
FROM alpine:3.20
RUN apk add --no-cache iproute2 iputils iptables netcat-openbsd traceroute tcpdump dnsmasq bird
CMD ["sleep", "infinity"]
