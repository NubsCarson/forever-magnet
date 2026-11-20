// Modified for Forever Magnet. See the repository NOTICE.
use std::{
    borrow::Cow,
    io::{self, Read, Write},
};

pub const BLOCK: usize = 256 * 1024;
pub const FRAME_HEADER: usize = 5;
pub const MAGIC: &[u8; 4] = b"FMB1";
pub const HEADER: usize = MAGIC.len() + 8;

pub const RAW: u8 = 0;
pub const DEFLATE: u8 = 1;
pub const ZSTANDARD: u8 = 2;
pub const BROTLI: u8 = 3;

pub fn pack(input: &[u8]) -> io::Result<(u8, Cow<'_, [u8]>)> {
    let mut best = (RAW, Cow::Borrowed(input));
    let mut consider = |codec, candidate: Vec<u8>| {
        // The codec field consumes ten more bytes in the IQ manifest.
        let extra = if best.0 == RAW { 10 } else { 0 };
        if candidate.len() + extra < best.1.len() {
            best = (codec, Cow::Owned(candidate));
        }
    };
    consider(ZSTANDARD, zstd::bulk::compress(input, 9)?);
    let mut deflate =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    deflate.write_all(input)?;
    consider(DEFLATE, deflate.finish()?);
    let mut brotli = brotli::CompressorWriter::new(Vec::new(), 8192, 7, 18);
    brotli.write_all(input)?;
    consider(BROTLI, brotli.into_inner());
    Ok(best)
}

pub fn unpack(codec: u8, data: Vec<u8>, expected: usize) -> io::Result<Vec<u8>> {
    let decode = |input: &mut dyn Read| -> io::Result<Vec<u8>> {
        let mut output = Vec::with_capacity(expected);
        input.take(expected as u64 + 1).read_to_end(&mut output)?;
        Ok(output)
    };
    let output = match codec {
        RAW => data,
        DEFLATE => decode(&mut flate2::read::DeflateDecoder::new(&data[..]))?,
        ZSTANDARD => zstd::bulk::decompress(&data, expected)?,
        BROTLI => decode(&mut brotli::Decompressor::new(&data[..], 8192))?,
        _ => return Err(io::Error::other("Unknown archive codec")),
    };
    if output.len() != expected {
        return Err(io::Error::other("Archive block length mismatch"));
    }
    Ok(output)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;

    #[unsafe(no_mangle)]
    extern "C" fn fm_block_size() -> usize {
        BLOCK
    }

    #[unsafe(no_mangle)]
    extern "C" fn fm_alloc(size: usize) -> *mut u8 {
        Box::into_raw(vec![0u8; size].into_boxed_slice()).cast()
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn fm_free(pointer: *mut u8, size: usize) {
        // The worker passes a live allocation from fm_alloc and its original size.
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, size)) });
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn fm_pack(input: *const u8, size: usize, output: *mut u8) -> usize {
        if size == 0 || size > BLOCK {
            return 0;
        }
        // The worker supplies disjoint buffers of BLOCK and BLOCK + FRAME_HEADER bytes.
        let source = unsafe { std::slice::from_raw_parts(input, size) };
        let Ok((codec, payload)) = pack(source) else {
            return 0;
        };
        let size = payload.len() + FRAME_HEADER;
        let frame = unsafe { std::slice::from_raw_parts_mut(output, size) };
        frame[0] = codec;
        frame[1..FRAME_HEADER].copy_from_slice(&(payload.len() as u32).to_le_bytes());
        frame[FRAME_HEADER..].copy_from_slice(&payload);
        size
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn fm_unpack(
        codec: u32,
        input: *const u8,
        size: usize,
        output: *mut u8,
        expected: usize,
    ) -> usize {
        // Accept the Code-In object limit for stored bytes, including legacy compressed blocks.
        if codec > u32::from(BROTLI) || size > 512 * 1024 || expected > BLOCK {
            return usize::MAX;
        }
        // The caller supplies live, disjoint allocations of size and expected bytes.
        let source = unsafe { std::slice::from_raw_parts(input, size) };
        let Ok(decoded) = unpack(codec as u8, source.to_vec(), expected) else {
            return usize::MAX;
        };
        unsafe { std::slice::from_raw_parts_mut(output, expected) }.copy_from_slice(&decoded);
        expected
    }
}
