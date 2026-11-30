use serde::{Serialize, Serializer};

/// Error sent to the UI as a plain message.
/// Deliberately not `Display`, so the blanket `From` below can turn any error into one.
#[derive(Debug)]
pub struct AppError(pub String);

impl<E: std::fmt::Display> From<E> for AppError {
    fn from(e: E) -> Self {
        AppError(e.to_string())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

pub type R<T> = Result<T, AppError>;

pub fn fail<T>(msg: impl Into<String>) -> R<T> {
    Err(AppError(msg.into()))
}
