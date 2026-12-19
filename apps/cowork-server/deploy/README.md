# An always-on team server

Hosting from Ari is the easy start, but the server is only up while that
computer is on and Ari is open. For a team server that is always there, run it
on a small machine of its own. This folder holds everything that needs:
`docker-compose.yml` runs the published image (`ghcr.io/j35dev/ari-team-server`)
behind Caddy, which gets and renews an HTTPS certificate on its own.

You need a machine with a public IP address and a domain name pointing at it.

## 1. A machine

Any Linux VPS with 1 GB of memory is enough. Oracle Cloud's **Always Free** tier
is a good free choice:

1. Create an Oracle Cloud account and choose **Create a VM instance**.
2. Pick the **Ampere** shape (`VM.Standard.A1.Flex`, 1 OCPU and 6 GB is plenty)
   and the **Ubuntu** image. Add your SSH key.
3. Open the instance's subnet, then its **Security List**, and add ingress rules
   for TCP ports **80** and **443** from `0.0.0.0/0`.
4. Oracle's Ubuntu images also block those ports on the machine itself. After
   you SSH in, open them:

   ```sh
   sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```

On another provider, just make sure ports 80 and 443 are open.

## 2. A domain

Add a DNS `A` record for a name such as `team.example.com` pointing at the
machine's public IP address. No domain? `<ip-with-dashes>.sslip.io` (for example
`203-0-113-9.sslip.io`) resolves to that address and works with Caddy.

## 3. Run it

```sh
curl -fsSL https://get.docker.com | sudo sh
mkdir ari-team && cd ari-team
# Copy docker-compose.yml and Caddyfile from this folder into ari-team/, then:
echo "TEAM_DOMAIN=team.example.com" > .env
sudo docker compose up -d
sudo docker compose logs team
```

The log shows the **signup token** once, on first start. It is also kept in the
data volume (`docker compose exec team cat /data/signup-token`). Only someone
with it can create a team here; everyone else joins with an invite link.

## 4. Use it

In Ari, choose **Team**, then **Create a team**, then **On a server you or your
company runs**. Enter `https://team.example.com` and the signup token. Then
invite people from the team menu.

## Keeping it up to date

```sh
sudo docker compose pull && sudo docker compose up -d
```

Everything lives in the `team-data` volume. Back it up with
`sudo docker compose exec team node -e "new (require('node:sqlite').DatabaseSync)('/data/cowork.sqlite').exec(\"VACUUM INTO '/data/backup.sqlite'\")"`
and copy `backup.sqlite` off the machine.
