# Sourced by up.sh: the instance's lab TLS certificate (a one-use CA signs the server certificate).

# True while the certificate and the CA both have at least 7 days left, so a run does not start with a
# certificate that expires within the week (they last 30 days).
lab_certificate_valid() {
  local tls="$1" file
  for file in cert.pem ca.pem key.pem; do [[ -s "$tls/$file" ]] || return 1; done
  openssl x509 -checkend 604800 -noout -in "$tls/cert.pem" >/dev/null 2>&1 &&
    openssl x509 -checkend 604800 -noout -in "$tls/ca.pem" >/dev/null 2>&1
}

# make_lab_certificate <tls dir> <subjectAltName list>
make_lab_certificate() {
  local tls="$1" sans="$2"
  mkdir -p "$tls"
  # The functions' TLS client refuses a certificate that is both CA and server, so a one-use CA signs the
  # server certificate; ca.pem is what the containers trust, and the CA key is deleted at once.
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=cherry-seed-lab-ca \
    -keyout "$tls/ca-key.pem" -out "$tls/ca.pem" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -subj /CN=supabase.test -keyout "$tls/key.pem" -out "$tls/server.csr" >/dev/null 2>&1
  openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca-key.pem" -CAcreateserial -days 30 \
    -extfile <(printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\n' "$sans") -out "$tls/cert.pem" >/dev/null 2>&1
  rm -- "$tls/ca-key.pem" "$tls/server.csr" "$tls/ca.srl"
  # The directory is 0700 and holds this lab certificate's key; the gateway runs as another user in its container.
  chmod 644 "$tls/ca.pem" "$tls/cert.pem" "$tls/key.pem"
}
