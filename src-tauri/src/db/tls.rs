use native_tls::{Certificate, TlsConnector};

use crate::{
    error::{AppError, AppResult},
    shared_types::connection::{TlsConfig, TlsMode},
};

pub fn connector(tls: &TlsConfig) -> AppResult<TlsConnector> {
    let mut builder = TlsConnector::builder();
    if tls.mode == TlsMode::Verify {
        if let Some(path) = &tls.ca_file {
            let pem = std::fs::read(path)
                .map_err(|e| AppError::connection(format!("Could not read the CA certificate {path}: {e}")))?;
            let certificate = Certificate::from_pem(&pem)
                .map_err(|e| AppError::connection(format!("{path} is not a PEM certificate: {e}")))?;
            builder.add_root_certificate(certificate);
        }
    } else {
        builder.danger_accept_invalid_certs(true).danger_accept_invalid_hostnames(true);
    }
    builder.build().map_err(|e| AppError::connection(format!("Could not set up TLS: {e}")))
}
