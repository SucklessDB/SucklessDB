//! An SSH tunnel: a local port whose traffic comes out next to the database server.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use russh::{
    client::{self, AuthResult, Handle},
    keys::{self, agent::client::AgentClient, known_hosts, Algorithm, HashAlg, PrivateKeyWithHashAlg, PublicKey},
    Preferred,
};
use tokio::{io::copy_bidirectional, net::TcpListener, task::JoinHandle, time::timeout};

use crate::{
    error::{AppError, AppResult},
    secrets::Secrets,
    shared_types::connection::SshConfig,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct Tunnel {
    pub local_port: u16,
    session: Arc<Handle<HostCheck>>,
    forwarding: JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.forwarding.abort();
    }
}

impl Tunnel {
    pub fn is_closed(&self) -> bool {
        self.session.is_closed() || self.forwarding.is_finished()
    }

    /// `trusted` is the fingerprint the user confirmed for a host we do not know yet.
    pub async fn open(
        ssh: &SshConfig,
        secrets: &Secrets,
        known_hosts: PathBuf,
        trusted: Option<&str>,
        target: (String, u16),
    ) -> AppResult<Self> {
        let refusal = Arc::new(Mutex::new(None));
        let known = known_hosts::known_host_keys_path(&ssh.host, ssh.port, &known_hosts).unwrap_or_default();
        let preferred = Preferred { key: known_first(&known).into(), ..Preferred::DEFAULT };
        let check = HostCheck {
            host: ssh.host.clone(),
            port: ssh.port,
            known_hosts,
            trusted: trusted.map(str::to_owned),
            refusal: refusal.clone(),
        };
        let config =
            client::Config { preferred, keepalive_interval: Some(Duration::from_secs(30)), ..Default::default() };
        let connecting = client::connect(Arc::new(config), (ssh.host.as_str(), ssh.port), check);
        let mut session = timeout(CONNECT_TIMEOUT, connecting)
            .await
            .map_err(|_| AppError::connection(format!("SSH: {}:{} did not answer in time", ssh.host, ssh.port)))?
            .map_err(|error| {
                let refused = refusal.lock().ok().and_then(|mut r| r.take());
                refused.unwrap_or_else(|| ssh_error(error))
            })?;
        authenticate(&mut session, ssh, secrets).await?;

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| ssh_error(e.into()))?;
        let local_port = listener.local_addr().map_err(|e| ssh_error(e.into()))?.port();
        let session = Arc::new(session);
        let forwarding = tokio::spawn(forward(listener, session.clone(), target));
        Ok(Self { local_port, session, forwarding })
    }
}

/// A server has keys of several types. Asking for a remembered one is the only way to compare it.
fn known_first(known: &[(usize, PublicKey)]) -> Vec<Algorithm> {
    let is_known = |algorithm: &Algorithm| {
        known
            .iter()
            .any(|(_, key)| key.algorithm() == *algorithm || key.algorithm().is_rsa() && algorithm.clone().is_rsa())
    };
    let mut all = Preferred::DEFAULT.key.to_vec();
    all.sort_by_key(|algorithm| !is_known(algorithm));
    all
}

async fn forward(listener: TcpListener, session: Arc<Handle<HostCheck>>, (host, port): (String, u16)) {
    while let Ok((mut socket, from)) = listener.accept().await {
        let opened = session.channel_open_direct_tcpip(&host, port.into(), from.ip().to_string(), from.port().into());
        match opened.await {
            Ok(channel) => {
                tokio::spawn(async move {
                    // Ends with an error whenever either side hangs up, which is normal here.
                    let _ = copy_bidirectional(&mut socket, &mut channel.into_stream()).await;
                });
            }
            // Dropping the socket tells the database driver.
            Err(error) => log::warn!("SSH server refused to reach {host}:{port}: {error}"),
        }
    }
}

async fn authenticate(session: &mut Handle<HostCheck>, ssh: &SshConfig, secrets: &Secrets) -> AppResult<()> {
    let accepted = if let Some(path) = ssh.key_file.as_deref().filter(|p| !p.trim().is_empty()) {
        let passphrase = secrets.ssh_passphrase.as_deref().filter(|p| !p.is_empty());
        let key = keys::load_secret_key(expand_home(path), passphrase)
            .map_err(|e| AppError::connection(format!("SSH key {path}: {e}")))?;
        let key = PrivateKeyWithHashAlg::new(Arc::new(key), rsa_hash(session).await?);
        session.authenticate_publickey(&ssh.username, key).await.map_err(ssh_error)?.success()
    } else if let Some(password) = secrets.ssh_password.as_deref().filter(|p| !p.is_empty()) {
        session.authenticate_password(&ssh.username, password).await.map_err(ssh_error)?.success()
    } else {
        authenticate_with_agent(session, &ssh.username).await?
    };
    if accepted {
        return Ok(());
    }
    Err(AppError::connection(format!("SSH: {} refused to let {} in", ssh.host, ssh.username)))
}

/// Tries every key the running SSH agent offers.
async fn authenticate_with_agent(session: &mut Handle<HostCheck>, username: &str) -> AppResult<bool> {
    let no_agent = |e: keys::Error| {
        AppError::connection(format!("SSH needs a password or a key, and no SSH agent is available ({e})"))
    };
    let mut agent = connect_agent().await.map_err(no_agent)?;
    let hash = rsa_hash(session).await?;
    for key in agent.request_identities().await.map_err(no_agent)? {
        let result = session.authenticate_publickey_with(username, key, hash, &mut agent).await;
        match result {
            Ok(AuthResult::Success) => return Ok(true),
            Ok(AuthResult::Failure { .. }) => {}
            Err(error) => return Err(AppError::connection(format!("SSH agent: {error}"))),
        }
    }
    Ok(false)
}

#[cfg(unix)]
async fn connect_agent() -> Result<AgentClient<tokio::net::UnixStream>, keys::Error> {
    AgentClient::connect_env().await
}

#[cfg(windows)]
async fn connect_agent() -> Result<AgentClient<tokio::net::windows::named_pipe::NamedPipeClient>, keys::Error> {
    AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await
}

async fn rsa_hash(session: &Handle<HostCheck>) -> AppResult<Option<HashAlg>> {
    Ok(session.best_supported_rsa_hash().await.map_err(ssh_error)?.flatten())
}

fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), std::env::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(path),
    }
}

fn ssh_error(error: russh::Error) -> AppError {
    AppError::connection(format!("SSH: {error}"))
}

/// Compares the server's key with `known_hosts`, the same file `ssh` uses.
struct HostCheck {
    host: String,
    port: u16,
    known_hosts: PathBuf,
    trusted: Option<String>,
    /// Why the key was refused. The library itself only reports that it was.
    refusal: Arc<Mutex<Option<AppError>>>,
}

impl HostCheck {
    fn changed(&self, line: usize) -> bool {
        self.refuse(AppError::connection(format!(
            "SSH: the key of {} changed. Someone may be intercepting the connection. If you know the server \
             was replaced, remove line {line} from {}.",
            self.host,
            self.known_hosts.display()
        )))
    }

    fn refuse(&self, error: AppError) -> bool {
        if let Ok(mut refusal) = self.refusal.lock() {
            *refusal = Some(error);
        }
        false
    }
}

impl client::Handler for HostCheck {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKey) -> Result<bool, Self::Error> {
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let known = known_hosts::known_host_keys_path(&self.host, self.port, &self.known_hosts);
        let remembered = known.ok().and_then(|keys| keys.first().map(|(line, _)| *line));
        Ok(match known_hosts::check_known_hosts_path(&self.host, self.port, key, &self.known_hosts) {
            Ok(true) => true,
            Err(keys::Error::KeyChanged { line }) => self.changed(line),
            // It was asked for a type we know, so a key of another one is not the same server either.
            Ok(false) if remembered.is_some() => self.changed(remembered.unwrap_or_default()),
            // Also when the file does not exist yet.
            Ok(false) | Err(_) if self.trusted.as_deref() == Some(&fingerprint) => {
                if let Err(error) = known_hosts::learn_known_hosts_path(&self.host, self.port, key, &self.known_hosts) {
                    log::warn!("Could not remember the SSH host: {error}");
                }
                true
            }
            Ok(false) | Err(_) => {
                self.refuse(AppError::UnknownHost { host: self.host.clone(), port: self.port, fingerprint })
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_the_key_type_it_remembers() {
        let key = "AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBPenlvL3YgJbXSkM0oT+oRotrAbCCqGuV6jeKNXl/OO\
                   /hRtKU+Qtjp+JPASrw8Kx7jiqgQZXaBmRpj+5vQqlzBQ=";
        let known = keys::parse_public_key_base64(key).unwrap();
        assert_eq!(known_first(&[(1, known.clone())])[0], known.algorithm());
        assert_eq!(known_first(&[]), Preferred::DEFAULT.key.to_vec());
    }
}
