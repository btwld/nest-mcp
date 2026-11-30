---
"@nest-mcp/auth": patch
---

Match the IPv4 special-purpose exclusions of the guarded fetchers to their actual `/24` blocks (`192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `198.51.100.0/24`, `203.0.113.0/24`). The check previously compared only the first two octets and refused the whole surrounding `/16`, which made public hosts such as `192.0.78.24` unreachable even when explicitly allowed.
