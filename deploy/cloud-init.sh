#!/bin/bash
# Oracle VM user data (cloud-init), run once on first boot: opens the web
# ports in Ubuntu's own firewall, adds 2 GB swap and installs Docker.
# deploy.sh waits for /var/lib/trakio-ready.
iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
netfilter-persistent save
if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2
usermod -aG docker ubuntu
systemctl enable --now docker
touch /var/lib/trakio-ready
