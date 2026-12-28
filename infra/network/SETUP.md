# Network and database access

How traffic reaches Forge and what protects the public database ports. Apply
changes from a Tailscale session, with a second session open in case the first one
locks you out.

## Cloudflare Tunnel

The platform's tunnel uses a token, so its routes live in the Cloudflare
dashboard. There is no local `config.yml`.

| Hostname | Origin |
| --- | --- |
| `api.denizlg24.com` | `http://localhost:3001` |
| `search.denizlg24.com` | `http://localhost:7700` (Meilisearch) |
| `grafana.denizlg24.com` | `http://127.0.0.1:3300` |
| `*.denizlg24.com` | Caddy, which serves the applications |

Keep specific names before the wildcard.

`cloudflared` publishes its metrics on the host's loopback, which containers
cannot reach. `TUNNEL_HEALTH_URL` therefore points at the public
`https://api.denizlg24.com/healthz`, which also proves the tunnel works.

## Firewall

```sh
sudo bash infra/network/apply-firewall.sh
sudo ufw status numbered
```

| Traffic | Rule |
| --- | --- |
| Tailscale interface | Allowed |
| SSH, port 22 | Allowed from anywhere, rate limited: the way in when Tailscale is down |
| PostgreSQL 5433, MongoDB 27018, Redis 6380 | Public |
| Redis with TLS, 6381 | Public only with `ENABLE_REDIS_TLS_PORT=true` |
| API 3001, terminal 3003 | Denied from outside |

The script does not enable UFW or change its default policy. Before enabling it
for the first time, confirm that SSH works both over Tailscale and from outside.

**Containers cannot reach host services without a rule**, because UFW drops
incoming traffic from the Docker networks too. The API needs this one for the web
terminal:

```sh
sudo ufw allow from 172.16.0.0/12 to any port 3003 proto tcp
```

A timeout in the API means the rule is missing. A refused connection means the
rule works and the terminal service is down.

## Public database ports

Projects hosted elsewhere connect to the databases directly. On Forge the
containers bind only to loopback (`DB_BIND_ADDRESS` in
`/etc/deniz-platform/platform.env`). Two host units open the public side:

| Unit | Does |
| --- | --- |
| `dz-db-ports.service` | Exposes the database ports |
| `dz-db-upnp.timer` | Keeps the router's port forwards alive |

Their files exist only on the host and in its backup, not in this repository.
`cloud-ddns.timer` keeps the DNS names on the current home address. It stops
updating when the `pi` active-site lease belongs to another host.

## fail2ban

**Ubuntu 24.04 ships fail2ban 1.0.2, which cannot run on its Python 3.12**
(`No module named 'asynchat'`). Install the upstream 1.1.0 package:

```sh
sudo dpkg -i fail2ban_1.1.0-1.upstream1_all.deb
sudo systemctl enable --now fail2ban
sudo fail2ban-client status
```

**Database bans must go to the `DOCKER-USER` chain.** Traffic to a port that
Docker publishes never passes through `INPUT`, where UFW and the stock actions
write, so such a ban is recorded and blocks nothing. The database jails use
`action.d/deniz-docker-user.conf`; SSH stays on `ufw`.

After any change to how the ports are exposed, check that a ban still blocks a
real connection from outside, and that it lands in the right chain:

```sh
sudo fail2ban-client set deniz-cloud-redis banip 203.0.113.5
sudo iptables -n -L DOCKER-USER
sudo fail2ban-client set deniz-cloud-redis unbanip 203.0.113.5
```

Redis does not log failed sign-ins, so the `redis-acl-audit` container copies them
from its ACL log to the journal. Jails and filters are in `infra/fail2ban/`.

## Database TLS

TLS is optional: the databases accept both encrypted and plain connections. It is
off by default, and only the host's `.env.pi` says whether it is on.

To enable it, add `LETSENCRYPT_EMAIL` to `/etc/deniz-cloud/ddns.env`, then:

```sh
sudo apt install certbot python3-certbot-dns-cloudflare
sudo /usr/local/lib/deniz-cloud/provision-db-certs.sh
sudo systemctl enable --now cloud-db-cert-renew.timer
```

One certificate covers the three database names. Set the modes in `.env.pi` and
run `sudo deniz-platform-ctl up`:

```dotenv
POSTGRES_TLS_MODE=on
MONGO_TLS_MODE=allowTLS
REDIS_TLS_MODE=allow
```

PostgreSQL and MongoDB keep their ports. Redis adds 6381. Clients opt in, and the
system's certificate store is enough:

```text
postgresql://USER:PASSWORD@postgres.denizlg24.com:5433/DB?sslmode=verify-full
mongodb://USER:PASSWORD@mongodb.denizlg24.com:27018/DB?authSource=admin&tls=true
rediss://default:PASSWORD@redis.denizlg24.com:6381
```

Afterwards, check from outside the private network that plain clients still
connect on all three ports.
