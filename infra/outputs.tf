output "url" {
  value = "https://${var.domain}/"
}

output "distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "bucket" {
  value = aws_s3_bucket.site.id
}

output "dns_records" {
  description = "CNAME records the domain needs on Cloudflare, all \"DNS only\" (not proxied)."
  value = merge(
    # the domain and its wildcard share one record
    { for name, values in { for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_name => o.resource_record_value... } : name => values[0] },
    { (var.domain) = aws_cloudfront_distribution.site.domain_name, "www.${var.domain}" = aws_cloudfront_distribution.site.domain_name },
  )
}
