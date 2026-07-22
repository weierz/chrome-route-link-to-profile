use anyhow::{bail, Context, Result};
use serde::{de::DeserializeOwned, Serialize};
use std::io::{Read, Write};

pub const MAXIMUM_MESSAGE_SIZE: usize = 1_048_576;

pub fn read_framed_message<T: DeserializeOwned>(reader: &mut impl Read) -> Result<T> {
    let mut header = [0_u8; 4];
    reader
        .read_exact(&mut header)
        .context("Native message header is missing.")?;
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAXIMUM_MESSAGE_SIZE {
        bail!("Native message length is invalid.");
    }
    let mut payload = vec![0; length];
    reader
        .read_exact(&mut payload)
        .context("Native message ended early.")?;
    serde_json::from_slice(&payload).context("Native message JSON is invalid.")
}

pub fn write_framed_message<T: Serialize>(writer: &mut impl Write, value: &T) -> Result<()> {
    let payload = serde_json::to_vec(value)?;
    if payload.len() > MAXIMUM_MESSAGE_SIZE {
        bail!("Native message length is invalid.");
    }
    writer.write_all(&(payload.len() as u32).to_le_bytes())?;
    writer.write_all(&payload)?;
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::NativeResponse;

    #[test]
    fn framing_round_trip() {
        let mut framed = Vec::new();
        write_framed_message(&mut framed, &NativeResponse::success()).unwrap();
        let decoded: serde_json::Value = read_framed_message(&mut framed.as_slice()).unwrap();
        assert_eq!(decoded["ok"], true);
    }
}
